import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChatHistoryManager } from '../chat-history.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { AIMessage } from '@langchain/core/messages';
import { EnhancedLangGraphService } from '../services/EnhancedLangGraphService.js';
import {
  FINALIZATION_RESERVE_STEPS,
  appSourceWriteKind,
  attemptedAppBuild,
  hasVerifiedCurrentBuild,
  hasPriorAppContentEvidence,
  MAX_FINAL_REPAIR_PASSES,
  initialFinalVerificationState,
  mutatesProjectSource,
  needsFinalVerification,
  recordBuildResult,
  recordSourceMutation,
  shouldCheckpointAfterRequest,
  verificationMetadata,
  type VerificationMetadata,
} from '../services/generationFinalization.js';

const call = (name: string, id = name, args: Record<string, unknown> =
  ['create_file', 'replace_in_file', 'append_to_file'].includes(name) ? { path: 'src/App.tsx' } : {}) => ({ name, id, args });
const response = (...calls: ReturnType<typeof call>[]) => new AIMessage({ content: calls.length ? '' : 'The app is complete.', tool_calls: calls });

test('an existing preview cannot report build success when its compiler fails', async t => {
  const redisUri = process.env.REDIS_URI;
  process.env.REDIS_URI = '';
  t.mock.timers.enable({ apis: ['setInterval'] });
  const [{ BuildTool }, { RemoteExecutionService }] = await Promise.all([
    import('../tools/BuildTool.js'),
    import('../services/RemoteExecutionService.js'),
  ]).finally(() => {
    if (redisUri === undefined) delete process.env.REDIS_URI;
    else process.env.REDIS_URI = redisUri;
  });
  const history = new ChatHistoryManager('preview-compile-fixture');
  const record = t.mock.method(history, 'addMessage', (..._args: Parameters<ChatHistoryManager['addMessage']>) => undefined);
  t.mock.method(history, 'saveToDatabase', async () => undefined);
  t.mock.method(ProjectMetadata, 'findOne', () => ({ select: () => ({ lean: async () => ({ hasSuccessfulBuild: true }) }) }));
  t.mock.method(RemoteExecutionService, 'checkLiveProject', async () => ({ success: true, errors: [], revision: 'current' }));
  let broken = true;
  const compile = t.mock.method(RemoteExecutionService, 'verifyBuild', async (..._args: Parameters<typeof RemoteExecutionService.verifyBuild>) => broken
    ? { success: false, output: "src/App.tsx(2,8): error TS6133: 'unused' is declared but its value is never read." }
    : { success: true, output: '' });
  const build = new BuildTool(undefined, history, 'preview-compile-fixture', 'project', '.');
  await assert.rejects(build.execute({}), /TS6133/);
  assert.deepEqual(record.mock.calls.map(call => call.arguments[2]?.status), ['in-progress', 'failed']);
  assert.deepEqual(compile.mock.calls[0].arguments[2], { repairImports: false });
  broken = false;
  await assert.match(await build.execute({}), /preview compiled/);
  assert.equal(record.mock.calls.at(-1)?.arguments[2]?.status, 'completed');
});

test('a batch of tools emits each completed file result once, including non-final writes', async t => {
  const h = await graphHarness(t, { responses: [
    response(call('create_file', 'first', { path: 'src/A.tsx' }), call('replace_in_file', 'second', { path: 'src/B.tsx' }), call('read_file', 'read')),
    response(call('build_project')), response(),
  ] });
  await h.run();
  const results = h.chunks.filter((chunk: any) => chunk.type === 'tool_response');
  assert.deepEqual(results.map((chunk: any) => chunk.tool_call_id), ['first', 'second', 'read', 'build_project']);
});

test('a Stripe approval executes before the model can choose the next tool', async t => {
  const id = 'a'.repeat(24);
  const h = await graphHarness(t, {
    responses: [response(call('stripe_api_search')), response()],
    async invoke(name, args) {
      if (name !== 'resume_approved_action') return 'ok';
      assert.deepEqual(args, { id });
      return JSON.stringify({ approvedAction: 'stripe_get_account_info', result: { success: true } });
    },
  });
  await h.run(`Resume approved Builder action ${id}.`);
  assert.deepEqual(h.calls, ['resume_approved_action', 'stripe_api_search']);
  assert.match(h.modelInputs[0], /"approvedAction":"stripe_get_account_info"/);
  assert.deepEqual(h.chunks.filter(chunk => chunk.type === 'tool_response').map(chunk => chunk.tool_name), h.calls);
});

test('a rejected approval stops before the model can run any tools', async t => {
  const h = await graphHarness(t, {
    responses: [],
    async invoke() { return 'Tool execution failed: This Builder action is not available to your account.'; },
  });
  await assert.rejects(h.run(`Resume approved Builder action ${'b'.repeat(24)}.`), /not available to your account/);
  assert.deepEqual(h.calls, ['resume_approved_action']);
  assert.equal(h.modelInputs.length, 0);
  assert.equal(h.chunks.find(chunk => chunk.type === 'tool_response').tool_name, 'resume_approved_action');
});

test('Shopify authorization verifies the connection before the model continues', async t => {
  const id = 'a'.repeat(24);
  const h = await graphHarness(t, {
    responses: [response(call('shopify_get_shop_domain')), response()],
    async invoke(name, args) {
      if (name !== 'shopify_connection_status') return 'ok';
      assert.deepEqual(args, { id });
      return JSON.stringify({ success: true, domain: 'fixture.myshopify.com' });
    },
  });
  await h.run(`Resume Shopify connection ${id}.`);
  assert.deepEqual(h.calls, ['shopify_connection_status', 'shopify_get_shop_domain']);
  assert.match(h.modelInputs[0], /fixture\.myshopify\.com/);
});

test('an approved Stripe action that requests the key form pauses before the model runs', async t => {
  const h = await graphHarness(t, {
    responses: [],
    async invoke() {
      return JSON.stringify({ status: 'awaiting_user', connectorRequest: {
        id: 'b'.repeat(24), kind: 'link', connector: 'stripe', name: 'Stripe', description: 'Connect Stripe to continue.',
      } });
    },
  });
  await h.run(`Resume approved Builder action ${'c'.repeat(24)}.`);
  assert.deepEqual(h.calls, ['resume_approved_action']);
  assert.equal(h.modelInputs.length, 0);
  assert.match(h.chunks.find(chunk => chunk.type === 'tool_response').content, /awaiting_user/);
});

test('unconfigured Shopify stops the run before same-batch source writes or another model call', async t => {
  const h = await graphHarness(t, {
    responses: [response(call('shopify_get_shop_domain'), call('create_file'))],
    async invoke() { return JSON.stringify({ success: false, status: 'blocked', code: 'SHOPIFY_NOT_CONFIGURED', error: 'Shopify setup unavailable.' }); },
  });
  await h.run('Connect Shopify before changing files.');
  assert.deepEqual(h.calls, ['shopify_get_shop_domain']);
  assert.equal(h.modelInputs.length, 1);
  assert.equal(h.metadata.at(-1)?.sourceRevision ?? 0, 0);
});

test('an approved Shopify action also stops on a configuration blocker', async t => {
  const h = await graphHarness(t, {
    responses: [],
    async invoke() { return JSON.stringify({ approvedAction: 'shopify_create_products', result: {
      success: false, status: 'blocked', code: 'SHOPIFY_NOT_CONFIGURED', error: 'Shopify setup unavailable.',
    } }); },
  });
  await h.run(`Resume approved Builder action ${'c'.repeat(24)}.`);
  assert.deepEqual(h.calls, ['resume_approved_action']);
  assert.equal(h.modelInputs.length, 0);
});

async function graphHarness(t: TestContext, options: {
  responses: AIMessage[];
  limit?: number;
  build?: (options?:any) => Promise<string>;
  invoke?: (name: string, args: Record<string, unknown>) => Promise<string>;
  signal?: AbortSignal;
  firstBuild?: boolean;
  allowBuildQuestions?: boolean;
  generatedImages?: number;
  restoredDecision?: boolean;
}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'bump-finalization-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls: string[] = [];
  const modelInputs: string[] = [];
  const boundTools: string[][] = [];
  const metadata: VerificationMetadata[] = [];
  const chunks: any[] = [];
  let modelIndex = 0;
  let toolsBound = true;
  const service = Object.create(EnhancedLangGraphService.prototype) as any;
  service.firstBuildImageDecisionRequired = options.firstBuild === true;
  service.allowBuildQuestions = options.allowBuildQuestions === true;
  const imageDecision = { decisionRecorded: options.restoredDecision === true, generatedCount: 0 };
  const singleImage = { completedCount: 0 };
  service.logsDir = directory;
  service.config = { maxConcurrentTools: 3 };
  service.onVerificationChanged = (value: VerificationMetadata) => metadata.push(value);
  service.tools = ['resume_approved_action', 'stripe_api_search', 'shopify_connection_status', 'shopify_get_shop_domain', 'list_connections', 'list_app_connectors', 'get_connection_configuration', 'call_gateway_connection', 'test_app_database_access','verify_app_backend','create_file', 'replace_in_file', 'append_to_file', 'set_app_name', 'run_shell_command', 'generate_image', 'prepare_app_images', 'import_remote_image', 'prepare_project_images', 'read_file', 'get_tasks', 'build_project'].map(name => ({
    name,
    async invoke(args: Record<string, unknown>) {
      calls.push(name);
      if (name === 'prepare_app_images') {
        imageDecision.decisionRecorded = true;
        imageDecision.generatedCount = options.generatedImages || 0;
      }
      const result = options.invoke ? await options.invoke(name, args) : 'ok';
      if (name === 'generate_image') singleImage.completedCount += 1;
      return result;
    },
  }));
  const invokeModel = async (messages: any[]) => {
    modelInputs.push(messages.map(message => String(message.content)).join('\n'));
    const result = options.responses[modelIndex++];
    if (!result) throw new Error('Unexpected extra model invocation');
    if (!toolsBound && result.tool_calls?.length) throw new Error('Final summary must not invoke tools');
    return result;
  };
  service.toolModel = {
    bindTools(tools: Array<{ name: string }>) {
      toolsBound = true;
      boundTools.push(tools.map(tool => tool.name));
      return { invoke: invokeModel };
    },
    invoke(messages: any[]) { toolsBound = false; return invokeModel(messages); },
  };
  service.toolManager = { baseToolManager: { getTool(name: string) {
    return name === 'prepare_app_images' ? imageDecision : name === 'generate_image' ? singleImage : undefined;
  }, async executeTool(name: string,_args:any,buildOptions:any) {
    assert.equal(name, 'build_project');
    calls.push('build_project');
    return options.build ? await options.build(buildOptions) : 'Build verified.';
  } } };
  service.graph = service.createSimplifiedStateGraph();
  const run = async (prompt = 'Build the requested app.') => {
    for await (const chunk of service.streamEnhancedResponse(prompt, '', [], { recursionLimit: options.limit ?? 160 }, options.signal)) chunks.push(chunk);
  };
  return { service, run, calls, modelInputs, boundTools, metadata, chunks };
}

test('a legacy failed build can prepare images while repairing only its test contract', async t => {
  const h = await graphHarness(t, {firstBuild:true, responses:[
    response(call('replace_in_file','repair',{path:'bump-ui-tests.json'})),
    response(call('prepare_app_images')),
    response(call('build_project')),
    response(),
  ]});
  await h.run();
  assert.ok(h.boundTools[0].includes('prepare_app_images'));
  assert.deepEqual(h.calls,['replace_in_file','prepare_app_images','build_project']);
});

test('a repair of existing app content can verify its test-contract edit without any image tool', async t => {
  const h=await graphHarness(t,{firstBuild:false,responses:[response(call('replace_in_file','repair',{path:'bump-ui-tests.json'})),response(call('build_project')),response()]});
  await h.run();
  assert.deepEqual(h.calls,['replace_in_file','build_project']);
});

test('a completed image decision survives a repair turn without image replanning or component rewrites', async t => {
  const h = await graphHarness(t, {firstBuild:true, restoredDecision:true, responses:[
    response(call('replace_in_file','repair',{path:'bump-ui-tests.json'})), response(call('build_project')), response(),
  ]});
  await h.run();
  assert.deepEqual(h.calls,['replace_in_file','build_project']);
});

test('all source, shell and image mutation tools invalidate earlier verification', () => {
  for (const name of ['create_file', 'replace_in_file', 'append_to_file', 'run_shell_command', 'generate_image', 'import_remote_image', 'prepare_project_images', 'setup_app_auth', 'setup_supabase_data', 'set_app_name', 'new_unknown_tool']) {
    assert.equal(mutatesProjectSource(name), true, name);
    const state = initialFinalVerificationState();
    recordBuildResult(state, null);
    assert.equal(needsFinalVerification(state), false);
    recordSourceMutation(state);
    assert.equal(needsFinalVerification(state), true);
    assert.equal(verificationMetadata(state).buildSucceeded, false);
  }
  for (const name of ['read_file', 'get_context', 'get_tasks', 'get_supabase_schema', 'build_project']) assert.equal(mutatesProjectSource(name), false, name);
  assert.equal(mutatesProjectSource('setup_app_database', { provisionOnly: true }), false);
  assert.equal(mutatesProjectSource('setup_app_database', { provisionOnly: false }), true);
});

test('only structured React source writes are classified as component work', () => {
  assert.equal(appSourceWriteKind('create_file', { path: 'public/watch.svg' }), null);
  assert.equal(appSourceWriteKind('create_file', { path: 'src/styles/variables.css' }), 'source');
  assert.equal(appSourceWriteKind('replace_in_file', { path: '.\\src\\App.tsx' }), 'component');
  assert.equal(appSourceWriteKind('append_to_file', { path: 'src/components/Catalog.jsx' }), 'component');
  assert.equal(appSourceWriteKind('create_file', { path: 'src/components/Icon.svg' }), null);
});

test('repair evidence comes from saved build or component edits, never user prose or a test-only file', () => {
  assert.equal(hasPriorAppContentEvidence([{role:'human',edits:[]}]),false);
  assert.equal(hasPriorAppContentEvidence([{role:'status',edits:[{path:'bump-ui-tests.json'}]}]),false);
  assert.equal(hasPriorAppContentEvidence([{role:'status',edits:[{path:'.\\src\\App.tsx'}]}]),true);
  assert.equal(hasPriorAppContentEvidence([{role:'build'}]),true);
});

test('source remains checkpoint eligible after failed verification or cancellation', () => {
  const state = initialFinalVerificationState();
  recordSourceMutation(state);
  recordBuildResult(state, null);
  assert.equal(hasVerifiedCurrentBuild(verificationMetadata(state)), true);
  assert.equal(shouldCheckpointAfterRequest(false, false, verificationMetadata(state)), true);
  assert.equal(shouldCheckpointAfterRequest(true, false, verificationMetadata(state)), true);
  recordSourceMutation(state);
  assert.equal(hasVerifiedCurrentBuild(verificationMetadata(state)), false);
  assert.equal(shouldCheckpointAfterRequest(false, false, verificationMetadata(state)), true);
  assert.equal(shouldCheckpointAfterRequest(false, true, verificationMetadata(state)), true);
  assert.equal(hasVerifiedCurrentBuild({ buildDetected: true, buildSucceeded: true }), false);
});

test('conversation-only turns do not start preview cleanup', () => {
  assert.equal(attemptedAppBuild(undefined), false);
  assert.equal(attemptedAppBuild({ sourceRevision: 0, buildDetected: false }), false);
  assert.equal(attemptedAppBuild({ sourceRevision: 1, buildDetected: false }), true);
  assert.equal(attemptedAppBuild({ sourceRevision: 0, buildDetected: true }), true);
});

test('mixed batches finish serial edits and image imports before the canonical build', async (t) => {
  const order: string[] = [];
  const h = await graphHarness(t, {
    responses: [response(call('build_project'), call('create_file'), call('import_remote_image')), response()],
    invoke: async name => { order.push(`${name}:start`); await new Promise(resolve => setTimeout(resolve, 3)); order.push(`${name}:done`); return 'ok'; },
    build: async () => { order.push('build'); return 'verified'; },
  });
  await h.run();
  assert.deepEqual(order, ['create_file:start', 'create_file:done', 'import_remote_image:start', 'import_remote_image:done', 'build']);
  assert.equal(h.metadata.at(-1)?.verifiedSourceRevision, 2);
  assert.equal(h.metadata.at(-1)?.buildSucceeded, true);
});

test('natural completion after a late image mutation verifies the latest source and withholds premature completion', async (t) => {
  const h = await graphHarness(t, { responses: [
    response(call('create_file'), call('build_project')),
    response(call('generate_image')),
    response(),
    new AIMessage('The latest version passed verification.'),
  ] });
  await h.run();
  assert.deepEqual(h.calls, ['create_file', 'build_project', 'generate_image', 'build_project']);
  assert.equal(h.metadata.at(-1)?.sourceRevision, 2);
  assert.equal(h.metadata.at(-1)?.verifiedSourceRevision, 2);
  assert.deepEqual(h.chunks.filter(chunk => chunk.type === 'agent_response' && chunk.content).map(chunk => chunk.content), ['The latest version passed verification.']);
});

test('a conversation with no source changes does not trigger a build', async (t) => {
  const h = await graphHarness(t, { responses: [response(call('read_file')), new AIMessage('This component renders your gallery.')] });
  await h.run();
  assert.deepEqual(h.calls, ['read_file']);
  assert.equal(h.metadata.length, 0);
});

test('a Build clarification ends the turn without executing sibling edit tools', async t => {
  const h = await graphHarness(t, {
    firstBuild: true,
    allowBuildQuestions: true,
    responses: [response(
      call('ask_build_questions', 'clarify', { questions: ['Who should receive the notes?'] }),
      call('create_file'),
    )],
  });
  await h.run();
  assert.ok(h.boundTools[0].includes('ask_build_questions'));
  assert.deepEqual(h.calls, []);
  assert.equal(h.metadata.length, 0);
  const clarification = h.chunks.find(chunk => chunk.metadata?.clarification);
  assert.equal(clarification?.content, '1. Who should receive the notes?');
  assert.deepEqual(clarification?.tool_calls, []);
});

test('Build clarification is available only before the first action', async t => {
  const h = await graphHarness(t, {
    allowBuildQuestions: true,
    responses: [response(call('read_file')), new AIMessage('The component renders the notes.')],
  });
  await h.run();
  assert.ok(h.boundTools[0].includes('ask_build_questions'));
  assert.ok(!h.boundTools[1].includes('ask_build_questions'));
  assert.deepEqual(h.calls, ['read_file']);
});

test('a question on a never-built project needs no image decision or build', async (t) => {
  const h = await graphHarness(t, {
    firstBuild: true,
    responses: [response(call('read_file')), new AIMessage('The component reads the current catalog.')],
  });
  await h.run();
  assert.deepEqual(h.calls, ['read_file']);
  assert.equal(h.metadata.length, 0);
});

test('a first app build asks for a structured image decision after source work', async (t) => {
  const h = await graphHarness(t, {
    firstBuild: true,
    responses: [
      response(call('create_file')),
      new AIMessage('Initial app content is written.'),
      response(call('prepare_app_images')),
      new AIMessage('The image decision is recorded.'),
      new AIMessage('The app is verified.'),
    ],
  });
  await h.run();
  assert.deepEqual(h.calls, ['create_file', 'prepare_app_images', 'build_project']);
  assert.equal(h.boundTools[0].includes('prepare_app_images'), true);
  assert.equal(h.boundTools[0].includes('generate_image'), true);
  assert.equal(h.boundTools[1].includes('prepare_app_images'), true);
  assert.equal(h.boundTools[1].includes('generate_image'), true);
  assert.match(h.modelInputs[2], /Before build_project, call prepare_app_images with \{\}/);
  assert.equal(h.metadata.at(-1)?.buildSucceeded, true);
});

test('requested image preparation is available before a component write', async (t) => {
  const h = await graphHarness(t, {
    firstBuild: true,
    responses: [
      response(call('set_app_name'), call('prepare_app_images')),
      response(call('create_file')),
      new AIMessage('Initial content and image decision are ready.'),
      new AIMessage('The app is verified.'),
    ],
  });
  await h.run();
  assert.deepEqual(h.calls, ['set_app_name', 'prepare_app_images', 'create_file', 'build_project']);
});

test('image tools remain available independently of the source file type', async (t) => {
  const h = await graphHarness(t, {
    firstBuild: true,
    responses: [
      response(call('create_file', 'svg-write', { path: 'public/watch.svg' })),
      response(call('create_file', 'component-write', { path: 'src/App.tsx' })),
      response(call('prepare_app_images')),
      new AIMessage('The app is ready.'),
      new AIMessage('The app is verified.'),
    ],
  });
  await h.run();
  assert.equal(h.boundTools[1].includes('prepare_app_images'), true);
  assert.equal(h.boundTools[2].includes('prepare_app_images'), true);
  assert.deepEqual(h.calls, ['create_file', 'create_file', 'prepare_app_images', 'build_project']);
});

test('a requested single image can be generated at the start of an app without another forced image plan', async t => {
  const h=await graphHarness(t,{firstBuild:true,responses:[response(call('generate_image')),response(call('create_file')),response(call('build_project')),response()]});
  await h.run();
  assert.deepEqual(h.calls,['generate_image','create_file','build_project']);
});

test('a failed single-image request does not falsely complete the initial image decision', async t => {
  const h=await graphHarness(t,{firstBuild:true,responses:[response(call('generate_image')),response(call('create_file')),response(),response(call('prepare_app_images')),response(),response()],invoke:async name=>{if(name==='generate_image')throw Error('Image generation failed');return 'ok';}});
  await h.run();
  assert.deepEqual(h.calls,['generate_image','create_file','prepare_app_images','build_project']);
});

test('shell-authored image integration reaches canonical verification with the exact generated paths', async (t) => {
  const generated = [{ assetKey: 'cake', publicUrl: '/generated-assets/cake-12345678.jpg' }];
  const h = await graphHarness(t, {
    firstBuild: true,
    generatedImages: generated.length,
    invoke: async name => name === 'prepare_app_images' ? JSON.stringify({generated}) : 'ok',
    build: async options => {
      assert.deepEqual(options.generatedImageUrls, generated.map(asset => asset.publicUrl));
      return 'verified';
    },
    responses: [
      response(call('prepare_app_images')),
      response(call('run_shell_command')),
      response(call('build_project')),
      new AIMessage('The app is verified.'),
    ],
  });
  await h.run();
  assert.deepEqual(h.calls, ['prepare_app_images', 'run_shell_command', 'build_project']);
  assert.equal(h.metadata.at(-1)?.buildSucceeded, true);
});

test('the reserved budget triggers verification before graph exhaustion and permits a focused image repair', async (t) => {
  let builds = 0;
  const h = await graphHarness(t, {
    limit: 16,
    responses: [response(call('create_file')), response(call('import_remote_image'), call('prepare_project_images'), call('build_project')), new AIMessage('The original image is restored and verified.')],
    build: async () => { if (++builds === 1) throw new Error('Image verification failed: original image returned 404.'); return 'verified'; },
  });
  await h.run();
  assert.deepEqual(h.calls, ['create_file', 'build_project', 'import_remote_image', 'prepare_project_images', 'build_project']);
  assert.match(h.modelInputs[1], /Final repair pass 1 of 10/);
  assert.match(h.modelInputs[1], /graph steps remaining/);
  assert.match(h.modelInputs[1], /Never guess URLs/);
  assert.equal(h.metadata.at(-1)?.buildSucceeded, true);
});

test('final verification stops at ten actual build calls and never publishes a broken app as completion', async (t) => {
  let builds = 0;
  const repairResponses = Array.from(
    { length: MAX_FINAL_REPAIR_PASSES },
    (_, index) => response(call('replace_in_file', `replace-${index}`), call('build_project', `build-${index}`)),
  );
  const h = await graphHarness(t, {
    limit: FINALIZATION_RESERVE_STEPS,
    responses: [response(call('create_file')), ...repairResponses],
    build: async () => { builds += 1; throw new Error('Required original image is still missing.'); },
  });
  await assert.rejects(h.run(), /Stopped after 10 build_project attempts/);
  assert.equal(builds, 10);
  assert.equal(h.modelInputs.length, 10);
  assert.equal(h.metadata.at(-1)?.buildSucceeded, false);
  assert.ok(h.chunks.every(chunk => chunk.content !== 'The app is complete.'));
});

test('natural completion cannot repeatedly build the same failed revision', async (t) => {
  let builds = 0;
  const h = await graphHarness(t, {
    limit: FINALIZATION_RESERVE_STEPS,
    responses: [
      response(call('create_file'), call('build_project')),
      ...Array.from({ length: MAX_FINAL_REPAIR_PASSES }, () => response()),
    ],
    build: async () => { builds += 1; throw new Error('The exact original asset is unavailable.'); },
  });
  await assert.rejects(h.run(), /could not be verified/);
  assert.equal(builds, 1);
  assert.equal(h.service.verification.repairPasses, 1);
});

test('a disconnected runner stops verification without a speculative source repair', async (t) => {
  const h = await graphHarness(t, {
    responses: [response(call('create_file')), response()],
    build: async () => { throw new Error('Remote operation failed (build/verify, ECONNREFUSED)'); },
  });
  await assert.rejects(h.run(), /ECONNREFUSED/);
  assert.equal(h.service.verification.repairPasses, 0);
  assert.deepEqual(h.calls, ['create_file', 'build_project']);
});

test('three failed optional RLS rounds allow a working app without forging policy passes',async t=>{
 let tests=0;const flags:boolean[]=[];
 const h=await graphHarness(t,{
  responses:[response(call('create_file')),...Array.from({length:3},(_,i)=>response(call('replace_in_file','edit-'+i),call('test_app_database_access','rls-'+i))),response(call('test_app_database_access','extra'),call('build_project')),response()],
  invoke:async name=>name==='test_app_database_access'?(tests++,JSON.stringify({passed:false,complete:false,missing:['notes:select:other_member']})):'edited',
  build:async options=>{flags.push(options.allowRlsWarnings);return 'Build successful with database policy warnings; RLS tests did NOT pass.';},
 });
 await h.run();assert.equal(tests,3);assert.deepEqual(flags,[true]);assert.equal(h.metadata.at(-1)?.buildSucceeded,true);
 assert.match(h.modelInputs.at(-1)!,/Three optional verification rounds failed/);
});

test('partial passing RLS batches do not erase failures; complete evidence does',async t=>{
 let tests=0;const flags:boolean[]=[];
 const h=await graphHarness(t,{
  responses:[response(call('create_file')),...Array.from({length:2},(_,i)=>response(call('test_app_database_access','fail-'+i))),response(call('test_app_database_access','partial')),response(call('test_app_database_access','complete')),response(call('test_app_database_access','fresh-fail')),response(call('build_project')),response()],
  invoke:async name=>name==='test_app_database_access'?JSON.stringify(++tests===3?{passed:true,complete:false}:tests===4?{passed:true,complete:true}:{passed:false,complete:false}):'ok',
  build:async options=>{flags.push(options.allowRlsWarnings);return 'verified';},
 });
 await h.run();assert.equal(tests,5);assert.deepEqual(flags,[false]);assert.equal(h.metadata.at(-1)?.buildSucceeded,true);
});

test('edits and RLS failures in the same batch consume one RLS round and no build attempt',async t=>{
 const h=await graphHarness(t,{
  responses:[response(call('create_file')),response(call('test_app_database_access','one'),call('test_app_database_access','two'),call('replace_in_file')),response(call('build_project')),response()],
  invoke:async name=>name==='test_app_database_access'?JSON.stringify({passed:false,complete:false}):'edited',
 });
 await h.run();assert.match(h.service.validationRepairBudget.message('database'),/1\/3/);assert.match(h.service.validationRepairBudget.message('build'),/1\/10/);
});

test('a runner diagnostic 500 stops verification without wasting source repair passes', async (t) => {
  const h = await graphHarness(t, {
    responses: [response(call('create_file')), response()],
    build: async () => { throw new Error("Remote operation failed (build/diagnose, 500): Cannot find module './runtime-brand'"); },
  });
  await assert.rejects(h.run(), /build\/diagnose, 500/);
  assert.equal(h.service.verification.repairPasses, 0);
  assert.deepEqual(h.calls, ['create_file', 'build_project']);
});

test('verification can finish at the budget boundary without an extra model call', async (t) => {
  const h = await graphHarness(t, {
    limit: 6,
    responses: [response(call('read_file')), response(call('create_file'))],
  });
  await h.run();
  assert.deepEqual(h.calls, ['read_file', 'create_file', 'build_project']);
  assert.equal(h.metadata.at(-1)?.buildSucceeded, true);
  assert.equal(h.modelInputs.length, 2);
});

test('failed source tools still require verification because they can partially write', async (t) => {
  const h = await graphHarness(t, {
    responses: [response(call('create_file')), response(), new AIMessage('The app passed verification.')],
    invoke: async () => { throw new Error('Write stopped after partial output.'); },
  });
  await h.run();
  assert.deepEqual(h.calls, ['create_file', 'build_project']);
});

test('an intentional abort during edits prevents final build and repair calls', async (t) => {
  const abort = new AbortController();
  const h = await graphHarness(t, {
    responses: [response(call('create_file'), call('build_project'))],
    signal: abort.signal,
    invoke: async () => { abort.abort(); throw new Error('AbortError'); },
  });
  await h.run();
  assert.deepEqual(h.calls, ['create_file']);
  assert.equal(h.metadata.at(-1)?.buildSucceeded, false);
});

test('a first mutation arriving too late is rejected before writing unverifiable source', async (t) => {
  const h = await graphHarness(t, {
    limit: 6,
    responses: [response(call('read_file', 'read-1')), response(call('read_file', 'read-2')), response(call('create_file'))],
  });
  await assert.rejects(h.run(), /no remaining verification budget/);
  assert.deepEqual(h.calls, ['read_file', 'read_file']);
  assert.equal(h.metadata.length, 0);
});


test('a connector permission card stops the graph and blocks sibling source and gateway calls', async t => {
  const h = await graphHarness(t, { responses: [response(call('call_gateway_connection', 'first'), call('create_file', 'later'), call('call_gateway_connection', 'second'))],
    invoke: async name => name === 'call_gateway_connection' ? JSON.stringify({ success: false, connectorRequest: {
      id: 'a'.repeat(24), connectionId: 'b'.repeat(24), kind: 'reconnect', name: 'Search Console', description: 'Approve the missing Google permissions.', scopes: [],
    } }) : 'should never run',
  });
  await h.run();
  assert.deepEqual(h.calls, ['call_gateway_connection']);
  assert.equal(h.service.verification.sourceRevision, 0);
  assert.equal(attemptedAppBuild(h.metadata.at(-1)), false);
});

test('a first-use connector link card stops the graph and blocks sibling source and gateway calls', async t => {
  const h = await graphHarness(t, { responses: [response(call('call_gateway_connection', 'first'), call('create_file', 'later'), call('call_gateway_connection', 'second'))],
    invoke: async name => name === 'call_gateway_connection' ? JSON.stringify({ success: false, status: 'awaiting_user', connectorRequest: {
      id: 'a'.repeat(24), connector: 'google_search_console', kind: 'link', name: 'Google Search Console', description: 'List verified sites.',
    } }) : 'should never run',
  });
  await h.run();
  assert.deepEqual(h.calls, ['call_gateway_connection']);
  assert.equal(h.service.verification.sourceRevision, 0);
  assert.equal(attemptedAppBuild(h.metadata.at(-1)), false);
});

test('connector discovery and data analysis do not trigger an app build', async t => {
  const names = ['list_connections', 'list_app_connectors', 'get_connection_configuration', 'call_gateway_connection'];
  for (const name of names) assert.equal(mutatesProjectSource(name), false);
  const h = await graphHarness(t, { responses: [response(...names.map(name => call(name))), new AIMessage('Reviewed search performance.')] });
  await h.run();
  assert.deepEqual(h.calls, names);
  assert.equal(h.service.verification.sourceRevision, 0);
});
