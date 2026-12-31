import assert from 'node:assert/strict';
import test from 'node:test';
import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generationFailureMessage, sanitizeGenerationDiagnostic, unfinishedBuildMessage } from '../ai-engine/generationFailure.js';
import { streamWithAdvancedLangGraph } from '../ai-engine/StreamHandler.js';
import { attachmentImageUrl } from '../ai-engine/attachmentImage.js';
import sharp from 'sharp';
import { EnhancedLangGraphService } from '../services/EnhancedLangGraphService.js';
import { AVAILABLE_MODELS, getModelConfig } from '../config/llm_models.js';
import { OPENAI_BYOK_MODELS, OPENAI_PLATFORM_MODELS } from '../../src/lib/builder/platform-models.js';
import { initialFinalVerificationState } from '../services/generationFinalization.js';
import { ChatHistoryManager } from '../chat-history.js';
import { Session } from '../models.js';
import { GenerationLifecycle, isServerShutdownAbort } from '../services/generationLifecycle.js';
import { persistServerInterruption, SERVER_INTERRUPTION_MESSAGE } from '../ai-engine/generationFailure.js';

test('the actual container entrypoint waits for API SIGTERM finalization before exiting', {skip: process.platform === 'win32'}, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'bump-shutdown-entry-'));
  let child: ReturnType<typeof spawn> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let output = '', stage = 'startup';
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  try {
    await mkdir(path.join(directory, 'node_modules/.bin'), {recursive: true});
    await mkdir(path.join(directory, 'bin'));
    await writeFile(path.join(directory, 'start.sh'), await readFile(new URL('../../start.sh', import.meta.url), 'utf8'));
    const idle = '#!/bin/sh\ntrap "exit 0" TERM INT\nwhile :; do sleep 1; done\n';
    for (const name of ['next', 'tsx']) await writeFile(path.join(directory, 'node_modules/.bin', name), idle, {mode: 0o755});
    await writeFile(path.join(directory, 'bin/wget'), '#!/bin/sh\nexit 0\n', {mode: 0o755});
    const marker = path.join(directory, 'saved');
    const api = path.join(directory, 'api.mjs');
    await writeFile(api, `import fs from 'node:fs/promises'; process.on('SIGTERM',async()=>{await new Promise(r=>setTimeout(r,150));await fs.writeFile(${JSON.stringify(marker)},'persisted');process.exit(0);});setInterval(()=>{},1000);console.log('fixture-api-ready');`);
    await writeFile(path.join(directory, 'bin/node'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(api)}\n`, {mode: 0o755});
    child = spawn('sh', ['start.sh'], {cwd: directory, env: {...process.env, ROLE: '', PATH: path.join(directory, 'bin') + ':' + process.env.PATH}, detached: true, stdio: ['ignore','pipe','pipe']});
    child.stderr!.on('data', chunk => { output = (output + chunk).slice(-4000); });
    const ended = new Promise<number | null>((resolve, reject) => { child!.once('error', reject); child!.once('exit', resolve); });
    const timedOut = new Promise<never>((_resolve, reject) => { deadline = setTimeout(() => reject(new Error(`Fixture ${stage} exceeded its deadline: ${output}`)), 5000); });
    await Promise.race([new Promise<void>(resolve => { child!.stdout!.on('data', chunk => { output = (output + chunk).slice(-4000); if (output.includes('fixture-api-ready')) resolve(); }); }), timedOut]);
    stage = 'shutdown';
    child.kill('SIGTERM');
    assert.equal(await Promise.race([ended, timedOut]), 0);
    assert.equal(await readFile(marker, 'utf8'), 'persisted', 'API cleanup must complete before the entrypoint exits');
  } finally {
    clearTimeout(deadline);
    if (child?.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
    await rm(directory, {recursive: true, force: true});
  }
});

test('diagnostics retain failing paths while removing URL credentials, query strings, auth headers and keys', () => {
  const detail = sanitizeGenerationDiagnostic(new Error([
    'Compile passed, but Runtime Check failed:',
    'GET https://user:password@example.test/card.png?token=private-query&signature=private-signature#access_token=private-fragment',
    'postgresql://dbuser:dbpassword@db.test/app?sslmode=require',
    'Authorization: Bearer private-header',
    'SUPABASE_SERVICE_ROLE_KEY="private-role-key"',
    '{"access_token":"private-access-token","password":"private-password"}',
    'src/components/Card.tsx(21,8): error TS2322: Type string is not assignable to number.',
  ].join('\n')));
  assert.match(detail, /example\.test\/card\.png/);
  assert.match(detail, /src\/components\/Card\.tsx\(21,8\): error TS2322/);
  for (const secret of ['user:password', 'dbuser', 'dbpassword', 'private-query', 'private-signature', 'private-fragment', 'private-header', 'private-role-key', 'private-access-token', 'private-password']) {
    assert.ok(!detail.includes(secret), secret);
  }
});

test('persisted diagnostics are bounded and redact configured secrets repeated without a label', () => {
  const envName = 'BUMP_TEST_DIAGNOSTIC_SECRET';
  process.env[envName] = 'configured-secret-canary';
  try {
    const detail = sanitizeGenerationDiagnostic(`Error: configured-secret-canary\n${'x'.repeat(4000)}\n${'extra\n'.repeat(100)}`);
    assert.ok(detail.length <= 2400);
    assert.ok(detail.split('\n').length <= 12);
    assert.doesNotMatch(detail, /configured-secret-canary/);
    assert.match(detail, /redacted/);
  } finally {
    delete process.env[envName];
  }
});

test('a graph limit retains the last failed check and gives a concrete way to continue', () => {
  const lastBuild = 'Runtime check failed: https://example.test/card.png?token=private-query returned 404.';
  const message = generationFailureMessage(new Error('Recursion limit of 160 reached without hitting a stop condition.'), lastBuild);
  assert.match(message, /step limit/);
  assert.match(message, /Ask Bump to continue/);
  assert.match(message, /Last build check/);
  assert.match(message, /card\.png.*returned 404/);
  assert.doesNotMatch(message, /private-query/);
  const unfinished = unfinishedBuildMessage('src/App.tsx: error TS2304: Cannot find name Card.');
  assert.equal(generationFailureMessage(new Error(unfinished), 'src/App.tsx: error TS2304: Cannot find name Card.'), sanitizeGenerationDiagnostic(unfinished));
});

function fakeHistory() {
  const writes: string[] = [];
  return {
    writes,
    toGeminiFormat: () => [{ role: 'human', content: 'Finish the app.' }],
    addMessage: (_role: string, content: string) => { writes.push(content); },
    saveToDatabase: async () => {},
  };
}

test('streaming preserves the current attachment visibility notes and retains historical file context', async () => {
  const prior = { role: 'human', content: 'A previous attachment has a saved path.' };
  const history = { ...fakeHistory(), toGeminiFormat: () => [prior, { role: 'human', content: 'Reconstructed paths only.' }] };
  const parts = [{ type: 'text', text: 'The attached image is available only as a project asset.' }];
  let seen = false;
  const service = { async *streamEnhancedResponse(prompt: unknown, _system: unknown, previous: unknown) {
    seen = true;
    assert.deepEqual(prompt, [{ type: 'text', text: 'The attached image is available only as a project asset.' }]);
    assert.deepEqual(previous, [prior]);
  } };
  await streamWithAdvancedLangGraph(service as any, history as any, parts, '', () => {}, 'attachment', {} as any);
  assert.ok(seen);
});

test('attachment images fit a multi-upload provider request and GIFs produce a still', async () => {
  const image = sharp({ create: { width: 600, height: 400, channels: 3, background: 'white' } });
  const png = (await image.clone().png({ compressionLevel: 0 }).toBuffer()).toString('base64');
  assert.equal(await attachmentImageUrl(png, 'image/png', 1), 'data:image/png;base64,' + png);
  const gif = (await image.clone().gif().toBuffer()).toString('base64');
  for (const url of [await attachmentImageUrl(gif, 'image/gif', 1), await attachmentImageUrl(png, 'image/png', 10)]) {
    assert.match(url, /^data:image\/jpeg;base64,/);
    const data = url.split(',')[1];
    assert.ok(data.length * 10 <= 2 * 1024 * 1024);
    assert.equal((await sharp(Buffer.from(data, 'base64')).metadata()).format, 'jpeg');
  }
});

test('source invalidation reaches the client only after the corresponding filesystem tool finishes', async () => {
  let contents = 'before';
  const history = { ...fakeHistory(), addEdit() {} };
  const events: Array<{ type: string; path?: string; contents: string }> = [];
  const service = { async *streamEnhancedResponse() {
    yield { type: 'agent_response', tool_calls: [{ id: 'edit', name: 'replace_in_file', args: { path: 'src/App.tsx' } }] };
    contents = 'after';
    yield { type: 'tool_response', tool_call_id: 'edit', tool_name: 'replace_in_file', content: 'Updated' };
  } };
  await streamWithAdvancedLangGraph(service as any, history as any, 'Edit', '', event => events.push({ ...event, contents }), 'edit-request', {} as any);
  assert.equal(events.find(event => event.type === 'ui_edit_update')?.contents, 'before');
  assert.deepEqual(events.filter(event => event.type === 'project_file_changed').map(({ type, path, contents }) => ({ type, path, contents })), [
    { type: 'project_file_changed', path: 'src/App.tsx', contents: 'after' },
  ]);
});

test('provider and recursion failures cannot turn an exhausted stream into success or fake recovery', async () => {
  for (const message of ['[GoogleGenerativeAI Error]: Service unavailable', 'Failed to parse stream', 'Recursion limit of 160 reached']) {
    const failure = new Error(message);
    const history = fakeHistory();
    const sent: unknown[] = [];
    const service = { async *streamEnhancedResponse() { yield { type: 'noop' }; throw failure; } };
    await assert.rejects(streamWithAdvancedLangGraph(service as any, history as any, 'Finish the app.', '', value => sent.push(value), 'request-test', {} as any), error => error === failure);
    assert.deepEqual(history.writes, []);
    assert.deepEqual(sent, []);
  }
});

test('legacy error chunks also terminate the stream; intentional aborts remain distinct', async () => {
  const service = { async *streamEnhancedResponse() { yield { type: 'error', content: 'Provider failed.' }; } };
  await assert.rejects(streamWithAdvancedLangGraph(service as any, fakeHistory() as any, 'Finish the app.', '', () => {}, 'request-test', {} as any), /Provider failed/);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(streamWithAdvancedLangGraph(service as any, fakeHistory() as any, 'Finish the app.', '', () => {}, 'request-test', {} as any, undefined, abort.signal), /AbortError/);
});

test('the model graph itself propagates provider errors instead of hiding them as SDK cleanup', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'bump-stream-failure-'));
  try {
    const service = Object.create(EnhancedLangGraphService.prototype) as any;
    service.logsDir = directory;
    const failure = new Error('[GoogleGenerativeAI Error]: Service unavailable');
    service.graph = { async *stream() { yield { messages: [] }; throw failure; } };
    await assert.rejects(service.streamEnhancedResponse('Finish the app.').next(), error => error === failure);
    const abort = new AbortController();
    abort.abort();
    assert.deepEqual(await service.streamEnhancedResponse('Finish the app.', '', [], {}, abort.signal).next(), { value: undefined, done: true });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Builder routes preview images by model and only retries rejected optional image input', async () => {
  const summary = JSON.stringify({ success: true, brokenImages: [] });
  const inspection = new ToolMessage({
    name: 'inspect_preview', content: summary, tool_call_id: 'inspect', artifact: [{ label: 'Desktop', jpeg: 'fixture-preview' }],
  });
  const state = { messages: [
    new HumanMessage('Review the preview.'),
    new AIMessage({ content: '', tool_calls: [{ name: 'inspect_preview', args: {}, id: 'inspect' }] }),
    inspection,
  ] };
  const requests: BaseMessage[][] = [];
  let failure: Error | undefined;
  const invoke = async (messages: BaseMessage[]) => {
    requests.push(messages);
    if (failure) {
      const error = failure;
      failure = undefined;
      throw error;
    }
    return new AIMessage('Reviewed.');
  };
  const service = Object.assign(Object.create(EnhancedLangGraphService.prototype), {
    modelName: 'glm-5.3',
    requestStepLimit: 100,
    visitedSteps: 0,
    verification: initialFinalVerificationState(),
    tools: [],
    toolModel: { bindTools: () => ({ invoke }) },
  });
  const hasInputImage = (messages: BaseMessage[]) => messages.some(message =>
    message instanceof HumanMessage && Array.isArray(message.content) && message.content.some(part => part.type === 'image_url'));
  const modelResult = await service.callModel(state);
  assert.equal(modelResult.messages[0].content, 'Reviewed.');
  assert.equal(requests.length, 1);
  assert.equal(hasInputImage(requests[0]), false);
  assert.ok(requests[0].some(message => message instanceof ToolMessage && message.content === summary));

  service.modelName = 'kimi-k2.7-code';
  await service.callModel(state);
  assert.equal(requests.length, 2);
  assert.equal(hasInputImage(requests[1]), true);

  failure = Object.assign(new Error('This model does not support images'), { status: 400 });
  await service.callModel(state);
  await service.callModel(state);
  assert.equal(requests.length, 5);
  assert.deepEqual(requests.slice(2).map(hasInputImage), [true, false, false]);
  assert.ok(requests[3].some(message => message instanceof ToolMessage && message.content === summary));
  assert.equal(inspection.artifact[0].jpeg, 'fixture-preview');

  service.previewImagesRejected = false;
  failure = Object.assign(new Error('Provider quota exceeded'), { status: 429 });
  await assert.rejects(service.callModel(state), /Provider quota exceeded/);
  assert.equal(requests.length, 6);
  assert.equal(hasInputImage(requests[5]), true);

  const attachment = new HumanMessage({ content: [
    { type: 'text', text: 'Describe my reference image.' },
    { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,fixture-user-attachment' } },
  ] });
  failure = Object.assign(new Error('This model does not support images'), { status: 400 });
  await assert.rejects(service.callModel({ messages: [attachment] }), /rejected the attached image/);
  assert.equal(requests.length, 7);
  assert.equal(hasInputImage(requests[6]), true);
});

test('vision routes serialize both the upload and the tool screenshot in each provider protocol', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  const upload = 'YXR0YWNobWVudA==', preview = 'cHJldmlldw==';
  const state = { messages: [
    new HumanMessage({ content: [{ type: 'text', text: 'Compare the reference.' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,' + upload } }] }),
    new AIMessage({ content: '', tool_calls: [{ name: 'inspect_preview', args: {}, id: 'call_fixture' }] }),
    new ToolMessage({ name: 'inspect_preview', content: 'Preview captured.', tool_call_id: 'call_fixture',
      artifact: [{ label: 'Desktop', jpeg: preview }] }),
  ] };
  let request: any;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    request = JSON.parse(await new Request(input, init).text());
    // Stop at the outbound wire boundary with a non-retriable fixture response.
    return Response.json({ error: { type: 'invalid_request_error', message: 'fixture capture' } }, { status: 400 });
  });
  const routes = [...OPENAI_PLATFORM_MODELS, ...OPENAI_BYOK_MODELS, ...Object.values(AVAILABLE_MODELS)
    .filter(model => model.provider !== 'gemini' && model.supportsImageInput === true)];
  for (const { id } of routes) {
    request = undefined;
    const model = getModelConfig(id);
    const service = new EnhancedLangGraphService('fixture-key', { getLangGraphTools: () => [] } as any,
      undefined, undefined, 'image-wire-fixture', id);
    await assert.rejects((service as any).callModel(state), /fixture capture/);
    assert.equal(request?.model, model.modelString, id);
    const messages = request.input ?? request.messages;
    const blocks = messages.filter((message: any) => message.role === 'user')
      .flatMap((message: any) => message.content).filter((block: any) => ['image', 'input_image', 'image_url'].includes(block.type));
    const expected = [['image/png', upload], ['image/jpeg', preview]];
    assert.deepEqual(blocks.map((block: any) => model.protocol === 'messages'
      ? [block.type, block.source.type, block.source.media_type, block.source.data]
      : [block.type, block.image_url?.url ?? block.image_url]),
    expected.map(([mime, data]) => model.protocol === 'messages' ? ['image', 'base64', mime, data]
      : [model.protocol === 'responses' ? 'input_image' : 'image_url', `data:${mime};base64,${data}`]), id);
  }
});

test('failed build and terminal cause survive database serialization and React history conversion', async (t) => {
  const sessionId = '0123456789abcdef01234567';
  const history = new ChatHistoryManager(sessionId);
  history.addMessage('human', 'Finish the app.');
  history.addMessage('build', 'Runtime check failed: missing card.png', { stepId: 'build-error', requestId: 'request-test', status: 'failed' });
  history.addMessage('assistant', 'Generation reached its step limit.', { stepId: 'generation-error-request-test', requestId: 'request-test' });
  const document = new Session({ project: sessionId, projectMetadataId: sessionId, chatHistory: history.getHistory() });
  t.mock.method(Session, 'findById', (() => ({ lean: async () => document.toObject() })) as any);
  const loaded = new ChatHistoryManager(sessionId);
  await loaded.loadFromDatabase();
  const rows = loaded.toReactFormat();
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1], { role: 'build', parts: [{ text: 'Runtime check failed: missing card.png' }], stepId: 'build-error', requestId: 'request-test', status: 'failed', timestamp: rows[1].timestamp });
  assert.equal(rows[2].requestId, 'request-test');
  assert.equal(rows[2].stepId, 'generation-error-request-test');
  assert.deepEqual(loaded.toGeminiFormat().map(message => message.role), ['human', 'assistant']);
});

test('cloud-profile shutdown aborts and drains the entire asynchronous finalizer', async () => {
  const lifecycle = new GenerationLifecycle();
  const controller = new AbortController();
  let release!: () => void;
  let saved = false;
  const work = lifecycle.track(new Promise<void>(resolve => { release = resolve; }).finally(async () => {
    await new Promise(resolve => setTimeout(resolve, 15));
    saved = true;
  }));
  lifecycle.beginShutdown([controller]);
  assert.equal(lifecycle.isStopping(), true);
  assert.equal(isServerShutdownAbort(controller.signal), true);
  assert.equal(await lifecycle.drain(2), false);
  assert.equal(saved, false);
  release();
  assert.equal(await lifecycle.drain(1000), true);
  assert.equal(saved, true);
  await work;
});

test('rejected work settles without leaving generation admission or drain stuck', async () => {
  const lifecycle = new GenerationLifecycle();
  const failure = new Error('Provider unavailable');
  const task = lifecycle.track(Promise.reject(failure));
  await assert.rejects(task, error => error === failure);
  assert.equal(await lifecycle.drain(1000), true);
  assert.equal(lifecycle.isStopping(), false);
});

test('server shutdown does not relabel an existing user cancellation', () => {
  const user = new AbortController(), server = new AbortController();
  user.abort();
  const lifecycle = new GenerationLifecycle();
  lifecycle.beginShutdown([user, server]);
  assert.equal(isServerShutdownAbort(user.signal), false);
  assert.equal(isServerShutdownAbort(server.signal), true);
  assert.equal(isServerShutdownAbort(new AbortController().signal), false);
});

test('interruption is saved before cleanup can report the message as persisted', async () => {
  const lifecycle = new GenerationLifecycle();
  const messages: unknown[] = [];
  let saved = false, finishSave!: () => void;
  const history = {
    addMessage: (...args: unknown[]) => { messages.push(args); },
    saveToDatabase: async () => { await new Promise<void>(resolve => { finishSave = resolve; }); saved = true; },
  };
  const work = lifecycle.track(persistServerInterruption(history as any, 'request-one'));
  lifecycle.beginShutdown();
  assert.equal(await lifecycle.drain(2), false);
  assert.equal(saved, false);
  finishSave();
  assert.equal(await lifecycle.drain(1000), true);
  assert.equal(await work, SERVER_INTERRUPTION_MESSAGE);
  assert.deepEqual(messages, [['assistant', SERVER_INTERRUPTION_MESSAGE, { requestId: 'request-one', stepId: 'generation-interrupted-request-one' }]]);
  assert.doesNotMatch(SERVER_INTERRUPTION_MESSAGE, /stopped by user/);
});
