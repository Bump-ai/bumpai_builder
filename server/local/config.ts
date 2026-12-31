/** Explicit local deployment selection. NODE_ENV continues to describe Node/Next behavior. */
export function isLocalMode(): boolean {
  const enabled = process.env.BUMP_LOCAL_MODE === 'true';
  if (enabled && process.env.NODE_ENV === 'production') {
    throw new Error('BUMP_LOCAL_MODE cannot be enabled in a production process');
  }
  return enabled;
}

function assertLoopback(name: string, protocol: string, originOnly = false): void {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required in local mode`);
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error(`${name} must be a valid local URL`); }
  if (url.protocol !== protocol) throw new Error(`${name} must use ${protocol} in local mode`);
  const localAppHost = name === 'BUMP_LOCAL_APP_ORIGIN' && url.hostname === 'app.bump.localhost';
  if (!localAppHost && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error(`${name} must point to loopback in local mode`);
  }
  if (url.username || url.password || url.hash) throw new Error(`${name} must not contain credentials or a fragment`);
  if (originOnly && (url.pathname !== '/' || url.search)) throw new Error(`${name} must be a local origin without a path or query`);
}

/** Fail before touching any database or cloud resource if the local profile is mixed. */
export function assertLocalConfiguration(): void {
  if (!isLocalMode()) return;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('BUMP_LOCAL_MODE cannot be enabled in a production process');
  }
  if (process.env.RUNNER_POOL_V2 === 'true') {
    throw new Error('The local profile uses Docker runners, not the Kubernetes runner pool');
  }
  assertLoopback('MONGODB_URI', 'mongodb:');
  assertLoopback('REDIS_URI', 'redis:');
  for (const key of [
    'STORAGE_EMULATOR_HOST', 'BUMP_LOCAL_APP_ORIGIN', 'BUMP_LOCAL_API_ORIGIN',
    'BUMP_LOCAL_CONTENT_ORIGIN', 'CREDENTIAL_BROKER_INTERNAL_URL', 'BUMP_API_PROXY_TARGET',
  ]) assertLoopback(key, 'http:', true);
  if (process.env.GCP_PROJECT_ID !== 'bump-local') {
    throw new Error('Local storage requires GCP_PROJECT_ID=bump-local');
  }
  for (const key of ['GCP_BUCKET_NAME', 'GCP_PUBLISHED_BUCKET_NAME']) {
    if (!process.env[key]?.startsWith('bump-local-')) {
      throw new Error(`${key} must be a dedicated bump-local-* bucket`);
    }
  }
}
