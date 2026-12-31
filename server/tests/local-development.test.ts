import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { devNull } from 'node:os';
import jwt from 'jsonwebtoken';
import { HumanMessage, ToolMessage } from '@langchain/core/messages';
import {
  authenticateLocalUser, createLocalAccessToken, createLocalSession,
  identityFromSessionCookie, LOCAL_SESSION_COOKIE, verifyLocalAccessToken, safeLocalReturnTo,
} from '../local/auth.js';
import { assertLocalModelExecution, assertLocalProviderCredentials, generateLocalApp, isDeterministicLocalProvider, localProviderMode, LocalDeterministicModel } from '../local/provider.js';
import { credentialAad, EnvelopeEncryptionService, LocalDataKeyWrapper } from '../services/credentials/EnvelopeEncryptionService.js';
import { sendLocalProviderResponse } from '../local/provider-http.js';
import { assertLocalConfiguration } from '../local/config.js';
import { beginLocalShutdown, isLocalShutdownStarted, trackLocalGeneration, waitForLocalGenerations } from '../local/generationLifecycle.js';

function localEnvironment(t: TestContext) {
  const entries = {
    BUMP_LOCAL_MODE: 'true', NODE_ENV: 'test',
    BUMP_LOCAL_AUTH_SECRET: 'test-local-auth-secret-at-least-32-characters',
    BUMP_LOCAL_CREDENTIAL_KEY: 'ab'.repeat(32), BUMP_LOCAL_LLM_MODE: 'fixture', GEMINI_API_KEY: '',
    RUNNER_POOL_V2: 'false', MONGODB_URI: 'mongodb://127.0.0.1:27017/bump_local',
    REDIS_URI: 'redis://127.0.0.1:6379/0', STORAGE_EMULATOR_HOST: 'http://127.0.0.1:4443',
    BUMP_LOCAL_APP_ORIGIN: 'http://localhost:3100', BUMP_LOCAL_API_ORIGIN: 'http://127.0.0.1:3101',
    BUMP_LOCAL_CONTENT_ORIGIN: 'http://127.0.0.1:3102', CREDENTIAL_BROKER_INTERNAL_URL: 'http://127.0.0.1:3110',
    BUMP_API_PROXY_TARGET: 'http://127.0.0.1:3101', GCP_PROJECT_ID: 'bump-local',
    GCP_BUCKET_NAME: 'bump-local-projects', GCP_PUBLISHED_BUCKET_NAME: 'bump-local-published',
  };
  const previous = Object.fromEntries(Object.keys(entries).map((key) => [key, process.env[key]]));
  Object.assign(process.env, entries);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
}

test('local generation defaults to the live provider and requires explicit fixture selection', async (t) => {
  localEnvironment(t);
  delete process.env.BUMP_LOCAL_LLM_MODE;
  assert.equal(localProviderMode(), 'live');
  assert.equal(isDeterministicLocalProvider(), false);
  await assert.rejects(new LocalDeterministicModel().invoke([new HumanMessage('Create a real app')]), /disabled/);
  process.env.BUMP_LOCAL_LLM_MODE = 'fixture';
  assert.equal(isDeterministicLocalProvider(), true);
  process.env.BUMP_LOCAL_LLM_MODE = 'deterministic';
  assert.throws(isDeterministicLocalProvider, /must be live or fixture/);
});

test('fixture mode refuses a selected OpenCode model instead of claiming a fake build used it', (t) => {
  localEnvironment(t);
  assert.doesNotThrow(() => assertLocalModelExecution({ requiresUserKey: false }));
  assert.throws(() => assertLocalModelExecution({ requiresUserKey: true }), /Restart it in live mode/);
  process.env.BUMP_LOCAL_LLM_MODE = 'live';
  assert.doesNotThrow(() => assertLocalModelExecution({ requiresUserKey: true }));
});

test('live startup requires Gemini authorization and never exposes provider credentials in errors', async (t) => {
  localEnvironment(t);
  process.env.BUMP_LOCAL_LLM_MODE = 'live';
  let requests = 0;
  const accepted: typeof fetch = async (url, options) => {
    requests += 1;
    assert.equal(String(url), 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1');
    assert.equal(new Headers(options?.headers).get('x-goog-api-key'), process.env.GEMINI_API_KEY);
    assert.equal(options?.redirect, 'error');
    assert.ok(options?.signal);
    return Response.json({ models: [] });
  };
  for (const invalid of ['', 'replace-with-your-key', 'AIza-too-short']) {
    process.env.GEMINI_API_KEY = invalid;
    await assert.rejects(assertLocalProviderCredentials(accepted), /requires a valid BUMP_LOCAL_GEMINI_API_KEY/);
  }
  assert.equal(requests, 0, 'Invalid configuration must fail without contacting the provider');
  const secret = `AIza${'x'.repeat(35)}`;
  process.env.GEMINI_API_KEY = secret;
  await assertLocalProviderCredentials(accepted);
  assert.equal(requests, 1);
  await assert.rejects(assertLocalProviderCredentials(async () => Response.json({ secret }, { status: 403 })), (error: Error) => {
    assert.match(error.message, /HTTP 403/);
    assert.ok(!String(error).includes(secret));
    return true;
  });
  await assert.rejects(assertLocalProviderCredentials(async () => { throw new Error(secret); }), (error: Error) => {
    assert.match(error.message, /Could not verify/);
    assert.ok(!String(error).includes(secret));
    return true;
  });
});

test('explicit fixture startup performs no Gemini credential or network checks', async (t) => {
  localEnvironment(t);
  await assertLocalProviderCredentials(async () => { throw new Error('Fixture mode must never call Gemini'); });
  process.env.BUMP_LOCAL_MODE = 'false';
  await assertLocalProviderCredentials(async () => { throw new Error('Normal deployment retains its existing startup contract'); });
});

test('the real API entrypoint refuses live startup without a Gemini key', { timeout: 65000 }, async (t) => {
  localEnvironment(t);
  const env: NodeJS.ProcessEnv = { ...process.env, DOTENV_CONFIG_PATH: devNull, BUMP_LOCAL_LLM_MODE: 'live', GEMINI_API_KEY: '' };
  delete env.NODE_TEST_CONTEXT;
  // Cold tsx compilation on a shared CI worker can exceed ten seconds.
  // Still require a real rejection, never accept a timeout as successful validation.
  await assert.rejects(promisify(execFile)(process.execPath, ['--import', 'tsx', 'server/server.ts'], { env, timeout: 60000 }), (error: unknown) => {
    const failure = error as { stdout: string; stderr: string; killed?: boolean };
    assert.equal(failure.killed, false);
    assert.match(failure.stderr, /Live local generation requires a valid BUMP_LOCAL_GEMINI_API_KEY/);
    assert.doesNotMatch(failure.stdout, /MongoDB Connected|Unified Bump AI Server|WebSocket server initialized/);
    return true;
  });
});

test('local configuration rejects external endpoints, unexpected schemes, and credential-bearing origins', (t) => {
  localEnvironment(t);
  assert.doesNotThrow(assertLocalConfiguration);
  for (const name of ['STORAGE_EMULATOR_HOST', 'BUMP_LOCAL_APP_ORIGIN', 'BUMP_LOCAL_API_ORIGIN',
    'BUMP_LOCAL_CONTENT_ORIGIN', 'CREDENTIAL_BROKER_INTERNAL_URL', 'BUMP_API_PROXY_TARGET']) {
    const original = process.env[name];
    for (const invalid of ['http://cloud.example.invalid', 'https://localhost:3100', 'http://user:password@localhost:3100', 'http://localhost:3100/path', 'http://localhost:3100/?upstream=cloud', 'http://localhost:3100/#fragment']) {
      process.env[name] = invalid;
      assert.throws(assertLocalConfiguration, new RegExp(name));
    }
    delete process.env[name];
    assert.throws(assertLocalConfiguration, new RegExp(name));
    process.env[name] = original;
  }
  for (const [name, invalid] of [['MONGODB_URI', 'mongodb+srv://localhost/bump_local'], ['REDIS_URI', 'https://localhost:6379']]) {
    const original = process.env[name];
    process.env[name] = invalid;
    assert.throws(assertLocalConfiguration, new RegExp(name));
    process.env[name] = original;
  }
});

test('API and broker reject mixed local configuration before service singletons initialize', { timeout: 15000 }, async (t) => {
  localEnvironment(t);
  const env: NodeJS.ProcessEnv = { ...process.env, DOTENV_CONFIG_PATH: '/dev/null', CREDENTIAL_BROKER_INTERNAL_URL: 'https://cloud.example.invalid' };
  delete env.NODE_TEST_CONTEXT;
  for (const entry of ['server/server.ts', 'server/credential-broker.ts']) {
    await assert.rejects(promisify(execFile)(process.execPath, ['--import', 'tsx', entry], { env, timeout: 5000 }), (error: unknown) => {
      const failure = error as { stdout: string; stderr: string; killed?: boolean };
      assert.equal(failure.killed, false);
      assert.match(failure.stderr, /CREDENTIAL_BROKER_INTERNAL_URL must use http:/);
      assert.doesNotMatch(failure.stdout, /SocketManager|MongoDB Connected|Listening on/);
      return true;
    });
  }
});

test('local shutdown aborts active work and waits for asynchronous generation cleanup', async (t) => {
  localEnvironment(t);
  const controller = new AbortController();
  let finish!: () => void;
  let cleanupFinished = false;
  const generation = trackLocalGeneration(new Promise<void>(resolve => { finish = resolve; }).finally(() => { cleanupFinished = true; }));
  beginLocalShutdown([controller]);
  assert.equal(controller.signal.aborted, true);
  assert.equal(isLocalShutdownStarted(), true);
  assert.equal(await waitForLocalGenerations(5), false, 'A pending finalizer cannot be reported as drained');
  finish();
  assert.equal(await waitForLocalGenerations(1000), true);
  await generation;
  assert.equal(cleanupFinished, true);
  process.env.BUMP_LOCAL_MODE = 'false';
  assert.equal(isLocalShutdownStarted(), false, 'Local shutdown cannot affect the normal deployment profile');
});

test('local login creates purpose-separated signed identities and rejects forged tokens', (t) => {
  localEnvironment(t);
  const user = authenticateLocalUser('owner@bump.local', 'BumpLocal123!')!;
  assert.equal(user.sub, 'local|owner');
  assert.equal(authenticateLocalUser(user.email, 'wrong-password'), null);
  assert.equal(authenticateLocalUser('unknown@bump.local', 'BumpLocal123!'), null);
  const session = createLocalSession(user);
  assert.deepEqual(identityFromSessionCookie(`${LOCAL_SESSION_COOKIE}=${session}`), user);
  assert.throws(() => verifyLocalAccessToken(session));
  const access = createLocalAccessToken(user);
  assert.equal(verifyLocalAccessToken(access.token).sub, user.sub);
  assert.equal(identityFromSessionCookie(`${LOCAL_SESSION_COOKIE}=${access.token}`), null);
  const forged = jwt.sign({ ...user, purpose: 'access' }, 'wrong-key', { issuer: 'bump-local-development', audience: 'bump-local-access' });
  assert.throws(() => verifyLocalAccessToken(forged));
  const expired = jwt.sign({ ...user, purpose: 'access' }, process.env.BUMP_LOCAL_AUTH_SECRET!, { issuer: 'bump-local-development', audience: 'bump-local-access', expiresIn: -1 });
  assert.throws(() => verifyLocalAccessToken(expired));
  Object.assign(process.env, { NODE_ENV: 'production' });
  assert.throws(() => createLocalSession(user), /disabled|production/);
  assert.throws(() => identityFromSessionCookie(`${LOCAL_SESSION_COOKIE}=${session}`), /production/);
});

test('local login return path remains on the application origin', () => {
  assert.equal(safeLocalReturnTo('/projects/123?tab=code'), '/projects/123?tab=code');
  for (const url of ['//external.example', '/\\external.example', 'https://external.example', '/\nexternal']) {
    assert.equal(safeLocalReturnTo(url), '/dashboard');
  }
});

test('local session adapter accepts proxy Headers across NextRequest bundle boundaries', async (t) => {
  localEnvironment(t);
  const { localAuth } = await import('../../src/lib/local-auth.js');
  const user = authenticateLocalUser('owner@bump.local', 'BumpLocal123!')!;
  const cookie = `${LOCAL_SESSION_COOKIE}=${createLocalSession(user)}`;
  const proxyRequest = { headers: new Headers({ cookie }) };
  const session = await localAuth.getSession(proxyRequest as never);
  assert.deepEqual(session?.user, user);
});

test('local envelope encryption survives service restart and binds owner metadata', async (t) => {
  localEnvironment(t);
  const aad = credentialAad({ environment: 'dev', userId: 'local|owner', credentialId: 'credential-1', provider: 'deepseek' });
  const first = new EnvelopeEncryptionService(new LocalDataKeyWrapper());
  const record = await first.encrypt('local-provider-fixture-key', aad);
  const restarted = new EnvelopeEncryptionService(new LocalDataKeyWrapper());
  assert.equal(await restarted.decrypt(record, aad), 'local-provider-fixture-key');
  assert.doesNotMatch(JSON.stringify(record), /local-provider-fixture-key/);
  await assert.rejects(restarted.decrypt(record, Buffer.from('wrong owner')));
  await assert.rejects(restarted.decrypt({ ...record, kmsKeyName: 'cloud-key' }, aad));
});

test('deterministic model reads source, writes an update, then calls the real build tool', async (t) => {
  localEnvironment(t);
  const model = new LocalDeterministicModel();
  const messages = [new HumanMessage('Create an app called "Local Notes"')] as Array<HumanMessage | ToolMessage | Awaited<ReturnType<typeof model.invoke>>>;
  const read = await model.invoke(messages);
  assert.equal(read.tool_calls?.[0].name, 'read_file');
  messages.push(read, new ToolMessage({ content: 'export default function App() { return null; }', tool_call_id: 'local-tool-0', name: 'read_file' }));
  const write = await model.invoke(messages);
  assert.equal(write.tool_calls?.[0].name, 'create_file');
  const source = write.tool_calls?.[0].args.content as string;
  assert.match(source, /const localTitle = "Local Notes"/);
  assert.match(source, /const localRevision = 1/);
  messages.push(write, new ToolMessage({ content: 'Successfully updated', tool_call_id: 'local-tool-1', name: 'create_file' }));
  const routes = await model.invoke(messages);
  assert.equal(routes.tool_calls?.[0].args.path, 'src/app-routes.ts');
  messages.push(routes, new ToolMessage({ content: 'Successfully updated', tool_call_id: 'local-tool-2', name: 'create_file' }));
  const icon = await model.invoke(messages);
  assert.equal(icon.tool_calls?.[0].name, 'create_file');
  assert.equal(icon.tool_calls?.[0].args.path, 'public/favicon.svg');
  assert.match(icon.tool_calls?.[0].args.content as string, /<svg[^>]+xmlns=.*>L<\/text>/);
  messages.push(icon, new ToolMessage({ content: 'Successfully created', tool_call_id: 'local-tool-3', name: 'create_file' }));
  const images = await model.invoke(messages);
  assert.equal(images.tool_calls?.[0].name, 'prepare_app_images');
  assert.deepEqual(images.tool_calls?.[0].args.slots, []);
  messages.push(images, new ToolMessage({ content: 'No images needed', tool_call_id: 'local-tool-4', name: 'prepare_app_images' }));
  const build = await model.invoke(messages);
  assert.equal(build.tool_calls?.[0].name, 'build_project');
  const edited = generateLocalApp('Change the heading to "Revised Notes" and make it green', source);
  assert.match(edited, /const localRevision = 2/);
  assert.match(edited, /const localTitle = "Revised Notes"/);
  assert.match(edited, /#15803d/);
  messages.push(build, new ToolMessage({ content: 'Tool execution failed: Compile Failed', tool_call_id: 'local-tool-5', name: 'build_project' }));
  await assert.rejects(model.invoke(messages), /Compile Failed/);
});

test('fixture follow-ups verify the app without rewriting public assets that force a Vite reload', async t => {
  localEnvironment(t);
  const model = new LocalDeterministicModel();
  const messages = [new HumanMessage('Change the heading to "Updated"')];
  const source = generateLocalApp('Create an app called "Local Notes"', '');
  const read = await model.invoke(messages);
  const history = [...messages, read, new ToolMessage({ content: source, tool_call_id: 'local-tool-0', name: 'read_file' })];
  const write = await model.invoke(history);
  assert.equal(write.tool_calls?.[0].args.path, 'src/App.tsx');
  history.push(write, new ToolMessage({ content: 'Updated', tool_call_id: 'local-tool-1', name: 'create_file' }));
  const build = await model.invoke(history);
  assert.equal(build.tool_calls?.[0].name, 'build_project');
  history.push(build, new ToolMessage({ content: 'Verified', tool_call_id: 'local-tool-2', name: 'build_project' }));
  assert.equal((await model.invoke(history)).tool_calls?.length ?? 0, 0);
});

test('offline broker transport fixtures are readable by the real provider SDK adapters', { timeout: 30000 }, async (t) => {
  const [{ default: express }, { ChatOpenAI }, { ChatAnthropic }, { ChatGoogleGenerativeAI }] = await Promise.all([
    import('express'), import('@langchain/openai'), import('@langchain/anthropic'), import('@langchain/google-genai'),
  ]);
  const app = express();
  app.use(express.raw({ type: '*/*' }));
  app.use((req, res) => {
    const adapter = req.path.startsWith('/anthropic') ? 'opencode/anthropic'
      : req.path.startsWith('/gemini') ? 'gemini/generative' : 'opencode/openai';
    sendLocalProviderResponse(res, adapter, req.path, req.body);
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const models = [
    new ChatOpenAI({ model: 'local-fixture', apiKey: 'local-fixture-key', configuration: { baseURL: `${origin}/openai` }, streaming: true, maxRetries: 0 }),
    new ChatOpenAI({ model: 'local-fixture', apiKey: 'local-fixture-key', configuration: { baseURL: `${origin}/openai` }, useResponsesApi: true, streaming: true, maxRetries: 0 }),
    new ChatAnthropic({ model: 'local-fixture', apiKey: 'local-fixture-key', anthropicApiUrl: `${origin}/anthropic`, streaming: true, maxRetries: 0 }),
    new ChatGoogleGenerativeAI({ model: 'gemini-local-fixture', apiKey: 'local-fixture-key', baseUrl: `${origin}/gemini`, streaming: true, maxRetries: 0 }),
  ];
  for (const model of models) {
    // Exercise the streaming API used by generation. invoke({ streaming: true })
    // also estimates tokens after streaming, downloading tokenizer metadata on
    // a clean worker; that is unrelated to this transport parsing check.
    let content = '';
    for await (const chunk of await model.stream([new HumanMessage('Hello')], { signal: AbortSignal.timeout(5000) })) {
      content += typeof chunk.content === 'string' ? chunk.content : JSON.stringify(chunk.content);
    }
    assert.match(content, /Local provider response/);
  }
});
