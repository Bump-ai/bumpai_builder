import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import dotenv from 'dotenv';
import { withoutSupabaseOAuthCredentials } from './local-supabase-oauth.mjs';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const localDirectory = path.join(root, '.local');

/** Fixture generation is a deliberate test choice; normal development uses Gemini. */
export function localProviderSettings(saved = {}, inherited = process.env) {
  const mode = (inherited.BUMP_LOCAL_LLM_MODE || saved.BUMP_LOCAL_LLM_MODE || 'live').trim();
  if (!['live', 'fixture'].includes(mode)) throw new Error('BUMP_LOCAL_LLM_MODE must be live or fixture');
  const apiKey = mode === 'live'
    ? (inherited.BUMP_LOCAL_GEMINI_API_KEY || saved.BUMP_LOCAL_GEMINI_API_KEY || '').trim()
    : '';
  return { mode, apiKey };
}

export function localEnvironment() {
  fs.mkdirSync(localDirectory, { recursive: true, mode: 0o700 });
  const envPath = path.join(localDirectory, 'env');
  const saved = fs.existsSync(envPath) ? dotenv.parse(fs.readFileSync(envPath)) : {};
  let updated = false;
  for (const name of [
      'BUMP_LOCAL_AUTH_SECRET', 'BUMP_LOCAL_CREDENTIAL_KEY', 'AUTH0_SECRET',
      'CREDENTIAL_BROKER_INTERNAL_SECRET', 'CREDENTIAL_BROKER_SESSION_SECRET',
      'PUBLISHED_SITE_SECRET', 'WORKER_ORIGIN_SIGNING_KEY',
      'BUMP_LOCAL_ARTIFACT_SECRET', 'PROJECT_SHARE_SECRET',
      'BUMP_LOCAL_DATABASE_PASSWORD', 'BUMP_DATABASE_ROLE_SECRET',
  ]) {
    if (!saved[name]) { saved[name] = randomBytes(32).toString('hex'); updated = true; }
  }
  if (updated) fs.writeFileSync(envPath, Object.entries(saved).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n', { mode: 0o600 });
  const webPort = saved.BUMP_LOCAL_WEB_PORT || '3100';
  const apiPort = saved.BUMP_LOCAL_API_PORT || '3101';
  const contentPort = saved.BUMP_LOCAL_CONTENT_PORT || '3102';
  const brokerPort = saved.BUMP_LOCAL_BROKER_PORT || '3110';
  const mongoPort = saved.BUMP_LOCAL_MONGO_PORT || '27017';
  const redisPort = saved.BUMP_LOCAL_REDIS_PORT || '6379';
  const storagePort = saved.BUMP_LOCAL_STORAGE_PORT || '4443';
  const databasePort = saved.BUMP_LOCAL_DATABASE_PORT || '55432';
  const provider = localProviderSettings(saved);
  return withoutSupabaseOAuthCredentials({
    ...process.env,
    ...saved,
    NODE_ENV: 'development',
    BUMP_LOCAL_MODE: 'true', NEXT_PUBLIC_LOCAL_MODE: 'true',
    NEXT_TELEMETRY_DISABLED: '1', OTEL_SDK_DISABLED: 'true',
    LANGSMITH_TRACING: 'false', LANGSMITH_TRACING_V2: 'false',
    LANGCHAIN_TRACING: 'false', LANGCHAIN_TRACING_V2: 'false',
    LANGSMITH_API_KEY: '', LANGCHAIN_API_KEY: '',
    BUMPAI_ENVIRONMENT: 'dev', RUNNER_POOL_V2: 'false',
    BUMP_LOCAL_WEB_PORT: webPort, BUMP_LOCAL_API_PORT: apiPort,
    BUMP_LOCAL_CONTENT_PORT: contentPort, BUMP_LOCAL_BROKER_PORT: brokerPort,
    BUMP_LOCAL_MONGO_PORT: mongoPort,
    BUMP_LOCAL_REDIS_PORT: redisPort, BUMP_LOCAL_STORAGE_PORT: storagePort,
    BUMP_LOCAL_APP_ORIGIN: `http://app.bump.localhost:${webPort}`,
    BUMP_LOCAL_API_ORIGIN: `http://127.0.0.1:${apiPort}`,
    BUMP_LOCAL_CONTENT_ORIGIN: `http://127.0.0.1:${contentPort}`,
    BUMP_LOCAL_ARTIFACT_ORIGIN: saved.BUMP_LOCAL_ARTIFACT_ORIGIN || `http://host.docker.internal:${apiPort}`,
    BUMP_LOCAL_DATA_DIR: path.join(localDirectory, 'data'),
    DATA_ROOT: path.join(localDirectory, 'data', 'projects'),
    BUMP_LOCAL_UPLOADS_ROOT: path.join(localDirectory, 'data', 'uploads'),
    BUMP_LOCAL_DOCKER_NETWORK: 'bumpai-local',
    BUMP_LOCAL_RUNNER_IMAGE: 'bumpai-local-runner:dev',
    BUMP_LOCAL_LLM_MODE: provider.mode,
    NEXT_PUBLIC_LOCAL_LLM_MODE: provider.mode,
    MONGODB_URI: `mongodb://127.0.0.1:${mongoPort}/bump_local?replicaSet=rs0&directConnection=true`,
    DATABASE_URL: '',
    BUMP_LOCAL_DATABASE_PORT: databasePort,
    BUMP_DATABASE_ADMIN_URL: `postgresql://bump_local_admin:${encodeURIComponent(saved.BUMP_LOCAL_DATABASE_PASSWORD)}@127.0.0.1:${databasePort}/postgres`,
    BUMP_DATABASE_ROLE_SECRET: saved.BUMP_DATABASE_ROLE_SECRET,
    BUMP_DATABASE_ENVIRONMENT: 'local',
    BUMP_DATABASE_NAMESPACE: 'bump_local',
    BUMP_DATABASE_REGION: 'Local',
    REDIS_URI: `redis://127.0.0.1:${redisPort}/0`, REDIS_URL: `redis://127.0.0.1:${redisPort}/0`,
    REDIS_CA_CERT: '', NODE_EXTRA_CA_CERTS: '',
    STORAGE_EMULATOR_HOST: `http://127.0.0.1:${storagePort}`,
    GCP_PROJECT_ID: 'bump-local', GOOGLE_CLOUD_PROJECT: 'bump-local',
    GCP_BUCKET_NAME: 'bump-local-projects',
    GCP_PUBLISHED_BUCKET_NAME: 'bump-local-published', PUBLISHED_BUCKET_NAME: 'bump-local-published',
    GOOGLE_APPLICATION_CREDENTIALS: '',
    AUTH0_BASE_URL: `http://app.bump.localhost:${webPort}`,
    AUTH0_ISSUER_BASE_URL: `http://app.bump.localhost:${webPort}`,
    AUTH0_AUDIENCE: 'bump-local-api', AUTH0_CLIENT_ID: 'bump-local', AUTH0_CLIENT_SECRET: 'local-only',
    CREDENTIAL_BROKER_ENABLED: 'true', NEXT_PUBLIC_CREDENTIAL_BROKER_ENABLED: 'true',
    CREDENTIAL_BROKER_URL: `http://127.0.0.1:${brokerPort}`,
    CREDENTIAL_BROKER_INTERNAL_URL: `http://127.0.0.1:${brokerPort}`,
    CREDENTIAL_KMS_KEY_NAME: 'local/development-key',
    GEMINI_API_KEY: provider.apiKey,
    OPENAI_API_KEY: provider.mode === 'live'
      ? (process.env.BUMP_LOCAL_OPENAI_API_KEY || saved.BUMP_LOCAL_OPENAI_API_KEY || process.env.OPENAI_API_KEY || '').trim()
      : '',
    STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', RESEND_API_KEY: '',
    CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_API_KEY: '',
    DOMAIN_NAME: `app.bump.localhost:${webPort}`, PREVIEW_DOMAIN: `127.0.0.1:${contentPort}`,
    NEXT_DIST_DIR: '.next-local', NEXT_PUBLIC_BUILDER_BACKEND: 'web-app',
    NEXT_PUBLIC_API_ENABLED: 'true', NEXT_PUBLIC_API_BASE_URL: '',
    BUMP_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
    NEXT_PUBLIC_BUILDER_WS_URL: `ws://127.0.0.1:${apiPort}`,
    NEXT_PUBLIC_PREVIEW_DOMAIN: `http://127.0.0.1:${contentPort}`,
    NEXT_PUBLIC_LOCAL_CONTENT_ORIGIN: `http://127.0.0.1:${contentPort}`,
    NEXT_PUBLIC_LOCAL_CONTENT_DOMAIN: 'bump.localhost',
    DOTENV_CONFIG_PATH: envPath,
  });
}

export function composeCommand() {
  if (spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' }).status === 0) return ['docker', ['compose']];
  if (spawnSync('docker-compose', ['version'], { stdio: 'ignore' }).status === 0) return ['docker-compose', []];
  throw new Error('Docker Compose is required (docker compose or docker-compose).');
}

export function run(command, args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`)));
  });
}

export async function compose(args, env = process.env) {
  const [command, prefix] = composeCommand();
  await run(command, [...prefix, '-f', 'compose.local.yaml', ...args], env);
}

export async function waitFor(url, milliseconds = 60_000) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    try { const response = await fetch(url, { signal: AbortSignal.timeout(2000) }); if (response.ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for ${url}`);
}
