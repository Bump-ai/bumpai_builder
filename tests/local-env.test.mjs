import assert from 'node:assert/strict';
import test from 'node:test';
import { localEnvironment, localProviderSettings } from '../scripts/local-env.mjs';

test('normal local development uses live Gemini and ignores unrelated inherited API keys', () => {
  assert.deepEqual(localProviderSettings({}, {}), { mode: 'live', apiKey: '' });
  assert.deepEqual(localProviderSettings({}, { GEMINI_API_KEY: 'unrelated-cloud-key' }), { mode: 'live', apiKey: '' });
  assert.deepEqual(localProviderSettings({ BUMP_LOCAL_GEMINI_API_KEY: 'dedicated-local-key' }, {}), { mode: 'live', apiKey: 'dedicated-local-key' });
});

test('fixtures require explicit selection and never pass a platform Gemini key', () => {
  const saved = { BUMP_LOCAL_LLM_MODE: 'live', BUMP_LOCAL_GEMINI_API_KEY: 'saved-local-key' };
  assert.deepEqual(localProviderSettings(saved, { BUMP_LOCAL_LLM_MODE: 'fixture', BUMP_LOCAL_GEMINI_API_KEY: 'shell-local-key' }), { mode: 'fixture', apiKey: '' });
  assert.deepEqual(localProviderSettings({ BUMP_LOCAL_LLM_MODE: 'fixture' }, {}), { mode: 'fixture', apiKey: '' });
  assert.throws(() => localProviderSettings({ BUMP_LOCAL_LLM_MODE: 'unknown' }, {}), /must be live or fixture/);
});

test('local launch overrides inherited cloud resources and disables external tracing', t => {
  const inherited = {
    MONGODB_URI: 'mongodb+srv://cloud.example.invalid/production',
    REDIS_URI: 'rediss://cloud.example.invalid:6379',
    CREDENTIAL_BROKER_INTERNAL_URL: 'https://broker.example.invalid',
    BUMP_API_PROXY_TARGET: 'https://api.example.invalid',
    GOOGLE_APPLICATION_CREDENTIALS: '/not-a-local-key.json',
    LANGSMITH_TRACING: 'true', LANGSMITH_TRACING_V2: 'true',
    LANGCHAIN_TRACING: 'true', LANGCHAIN_TRACING_V2: 'true',
    LANGSMITH_API_KEY: 'dummy-trace-key', LANGCHAIN_API_KEY: 'dummy-trace-key',
    SUPABASE_OAUTH_CLIENT_ID: 'inherited-oauth-id', SUPABASE_OAUTH_CLIENT_SECRET: 'inherited-oauth-secret',
    NEXT_PUBLIC_SUPABASE_OAUTH_CLIENT_SECRET: 'inherited-public-oauth-secret',
    OTEL_SDK_DISABLED: 'false', NEXT_TELEMETRY_DISABLED: '0',
  };
  const previous = Object.fromEntries(Object.keys(inherited).map(key => [key, process.env[key]]));
  Object.assign(process.env, inherited);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const env = localEnvironment();
  for (const key of ['MONGODB_URI', 'REDIS_URI', 'CREDENTIAL_BROKER_INTERNAL_URL', 'BUMP_API_PROXY_TARGET']) {
    assert.equal(new URL(env[key]).hostname, '127.0.0.1', key);
  }
  for (const key of ['LANGSMITH_TRACING', 'LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING', 'LANGCHAIN_TRACING_V2']) assert.equal(env[key], 'false');
  for (const key of ['GOOGLE_APPLICATION_CREDENTIALS', 'LANGSMITH_API_KEY', 'LANGCHAIN_API_KEY']) assert.equal(env[key], '');
  for (const key of ['SUPABASE_OAUTH_CLIENT_ID', 'SUPABASE_OAUTH_CLIENT_SECRET', 'NEXT_PUBLIC_SUPABASE_OAUTH_CLIENT_SECRET']) assert.equal(env[key], '');
  assert.equal(env.OTEL_SDK_DISABLED, 'true');
  assert.equal(env.NEXT_TELEMETRY_DISABLED, '1');
  assert.equal(new URL(env.BUMP_LOCAL_APP_ORIGIN).hostname, 'app.bump.localhost');
  assert.equal(env.AUTH0_BASE_URL, env.BUMP_LOCAL_APP_ORIGIN);
  assert.equal(env.AUTH0_ISSUER_BASE_URL, env.BUMP_LOCAL_APP_ORIGIN);
  assert.equal(env.NEXT_PUBLIC_LOCAL_CONTENT_DOMAIN, 'bump.localhost');
});
