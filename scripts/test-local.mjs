import assert from 'node:assert/strict';
import { localEnvironment, run, waitFor } from './local-env.mjs';

const env = localEnvironment();
assert.equal(env.BUMP_LOCAL_LLM_MODE, 'fixture', 'Fixture infrastructure tests require BUMP_LOCAL_LLM_MODE=fixture in both terminals. Use the live browser acceptance script to evaluate real generation.');
await waitFor(`${env.BUMP_LOCAL_API_ORIGIN}/api/internal/health`, 5000);
const health = await (await fetch(`${env.BUMP_LOCAL_API_ORIGIN}/api/internal/health`)).json();
assert.equal(health.localProviderMode, 'fixture', 'The running local API must use explicit fixture mode before these tests can run.');
const webHealth = await fetch(`http://127.0.0.1:${env.BUMP_LOCAL_WEB_PORT}/api/health`, {
  headers: { host: new URL(env.BUMP_LOCAL_APP_ORIGIN).host }, redirect: 'manual', signal: AbortSignal.timeout(5000),
});
assert.ok(webHealth.ok, 'The local Next.js server must be ready');
console.log('Running fixture infrastructure tests. These do not evaluate AI generation quality.');
await run(process.execPath, ['--import', 'tsx', '--test', '--test-concurrency=1', 'server/tests/local-development.test.ts', 'server/tests/local-published-return.test.ts', 'server/tests/local-provider-build.integration.test.ts', 'server/tests/local-storage.integration.test.ts', 'server/tests/local-http.integration.test.ts', 'server/tests/local-runtime.integration.test.ts'], env);
await run(process.execPath, ['scripts/test-local-browser.mjs'], env);
