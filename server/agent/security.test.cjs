const assert = require('node:assert/strict');
const test = require('node:test');
const {
  buildUserProcessEnv,
  createAgentAuthMiddleware,
  createGatewayAuthMiddleware,
  createGatewayRequestSigner,
  deriveGatewayPublicKey,
  resolvePathWithin,
  timingSafeStringEqual,
  validateRestoreUrl,
} = require('./security.js');
const { createTrafficGate } = require('./traffic-gate.js');

const secret = 'a'.repeat(64);

test('local restores accept only the configured local signed-artifact origin', () => {
  const local = { localMode: true, localOrigin: 'http://host.docker.internal:3101' };
  const url = 'http://host.docker.internal:3101/api/local/artifacts/payload.signature';
  assert.equal(validateRestoreUrl(url, local).href, url);
  for (const invalid of [
    url.replace(':3101', ':3102'),
    url.replace('host.docker.internal', 'example.com'),
    url.replace('/api/local/artifacts/', '/api/billing/'),
    `${url}?redirect=elsewhere`,
    `${url}#fragment`,
    url.replace('http://', 'http://user:password@'),
  ]) assert.throws(() => validateRestoreUrl(invalid, local));
});

test('local restore support leaves production HTTPS and bucket restrictions intact', () => {
  const cloud = { bucket: 'projects-prod', localOrigin: 'http://host.docker.internal:3101' };
  assert.equal(validateRestoreUrl('https://storage.googleapis.com/projects-prod/archive?signature=x', cloud).hostname, 'storage.googleapis.com');
  assert.throws(() => validateRestoreUrl('http://host.docker.internal:3101/api/local/artifacts/payload.signature', cloud));
  assert.throws(() => validateRestoreUrl('https://storage.googleapis.com/other-bucket/archive', cloud));
  assert.throws(() => validateRestoreUrl('http://storage.googleapis.com/projects-prod/archive', cloud));
});

function invoke(middleware, { path = '/exec', originalUrl = `/_agent${path}`, method = 'POST', headers = {} } = {}) {
  let nextCalled = false;
  let statusCode = 200;
  let body;
  const req = { path, originalUrl, method, headers: { ...headers } };
  const res = {
    status(code) { statusCode = code; return this; },
    json(value) { body = value; return this; },
  };
  middleware(req, res, () => { nextCalled = true; });
  return { nextCalled, statusCode, body };
}

test('constant-time comparison rejects malformed and incorrect credentials', () => {
  assert.equal(timingSafeStringEqual(secret, secret), true);
  assert.equal(timingSafeStringEqual('wrong', secret), false);
  assert.equal(timingSafeStringEqual(undefined, secret), false);
});

test('loopback control requests require a fresh per-lease gateway signature', () => {
  const now = 1_786_320_000_000;
  const runnerId = 'runner-01';
  const leaseVersion = '7';
  const timestamp = String(now);
  const nonce = Buffer.alloc(16, 7).toString('base64url');
  const originalUrl = '/_agent/fs/read?mode=utf8';
  const signer = createGatewayRequestSigner(secret);
  const headers = {
    'x-agent-gateway-timestamp': timestamp,
    'x-agent-gateway-nonce': nonce,
    'x-agent-gateway-signature': signer({
      method: 'POST', path: originalUrl, runnerId, leaseVersion, timestamp, nonce,
    }),
  };
  const middleware = createGatewayAuthMiddleware({
    publicKey: deriveGatewayPublicKey(secret), runnerId, leaseVersion, now: () => now,
    logger: { warn() {} },
  });

  assert.equal(invoke(middleware, { originalUrl, headers }).nextCalled, true);
  assert.equal(invoke(middleware, { originalUrl, headers }).statusCode, 403, 'nonce replay');

  const differentNonce = Buffer.alloc(16, 8).toString('base64url');
  const tamperedHeaders = {
    'x-agent-gateway-timestamp': timestamp,
    'x-agent-gateway-nonce': differentNonce,
    'x-agent-gateway-signature': signer({
      method: 'POST', path: originalUrl, runnerId, leaseVersion, timestamp, nonce: differentNonce,
    }),
  };
  assert.equal(invoke(middleware, { originalUrl: '/_agent/exec', headers: tamperedHeaders }).statusCode, 403);
});

test('mounted agent middleware protects every control route', () => {
  const middleware = createAgentAuthMiddleware({ secret, logger: { warn() {} } });
  for (const path of ['/exec', '/fs/read', '/fs/write', '/project/restore', '/build/publish', '/screenshot', '/health']) {
    const denied = invoke(middleware, { path });
    assert.equal(denied.nextCalled, false, path);
    assert.equal(denied.statusCode, 403, path);
  }
  assert.equal(invoke(middleware, { path: '/healthz' }).statusCode, 403);
  assert.equal(invoke(middleware, { headers: { 'x-agent-secret': secret } }).nextCalled, true);
});

test('runner and lease fencing headers bind a credential to one lease', () => {
  const middleware = createAgentAuthMiddleware({
    secret,
    runnerId: 'runner-01',
    leaseVersion: '7',
    logger: { warn() {} },
  });
  const validHeaders = {
    'x-agent-secret': secret,
    'x-runner-id': 'runner-01',
    'x-runner-lease-version': '7',
  };
  assert.equal(invoke(middleware, { headers: validHeaders }).nextCalled, true);
  assert.equal(invoke(middleware, { headers: { ...validHeaders, 'x-runner-id': 'runner-02' } }).statusCode, 403);
  assert.equal(invoke(middleware, { headers: { ...validHeaders, 'x-runner-lease-version': '6' } }).statusCode, 403);
});

test('user process environment excludes platform and runner credentials', () => {
  const environment = buildUserProcessEnv({
    PATH: '/usr/bin',
    HOME: '/app',
    AGENT_SECRET: secret,
    AUTH0_SECRET: 'auth0',
    CLOUDFLARE_API_TOKEN: 'cloudflare',
    GOOGLE_APPLICATION_CREDENTIALS: '/secret/key.json',
    PLAYWRIGHT_BROWSERS_PATH: '/ms-playwright',
    VITE_PUBLIC_THEME: 'dark',
  });
  assert.deepEqual(environment, {
    PATH: '/usr/bin',
    HOME: '/app',
    PLAYWRIGHT_BROWSERS_PATH: '/ms-playwright',
    VITE_PUBLIC_THEME: 'dark',
  });
});

test('path resolution rejects sibling-prefix and parent traversal', () => {
  assert.equal(resolvePathWithin('/app', 'src/index.ts'), require('path').resolve('/app/src/index.ts'));
  assert.throws(() => resolvePathWithin('/app', '../app-secret/file'), /traversal/);
  assert.throws(() => resolvePathWithin('/app', '/app2/file'), /traversal/);
});

test('public traffic is fail-closed until an authenticated activation can prove preview readiness', async () => {
  let ready = false;
  const gate = createTrafficGate(async () => ready);
  assert.equal(gate.isAllowed(), false);
  assert.deepEqual(await gate.setAllowed(true), { success: false, status: 409 });
  assert.equal(gate.isAllowed(), false);
  ready = true;
  assert.deepEqual(await gate.setAllowed(true), { success: true, status: 200, allowed: true });
  assert.equal(gate.isAllowed(), true);
  assert.deepEqual(await gate.setAllowed(false), { success: true, status: 200, allowed: false });
  assert.equal(gate.isAllowed(), false);
});
