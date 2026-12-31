const crypto = require('crypto');

function timingSafeStringEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const providedBuffer = Buffer.from(provided, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  if (providedBuffer.length !== expectedBuffer.length) return false;
  return crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}

function createAgentAuthMiddleware({ secret, runnerId, leaseVersion, logger = console }) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('AGENT_SECRET must contain at least 32 characters.');
  }

  return function requireAgentAuth(req, res, next) {
    const providedSecret = req.headers['x-agent-secret'];
    const providedRunnerId = req.headers['x-runner-id'];
    const providedLeaseVersion = req.headers['x-runner-lease-version'];
    const credentialMatches = timingSafeStringEqual(providedSecret, secret);
    const runnerMatches = !runnerId || timingSafeStringEqual(providedRunnerId, runnerId);
    const leaseMatches = !leaseVersion || timingSafeStringEqual(providedLeaseVersion, leaseVersion);

    if (!credentialMatches || !runnerMatches || !leaseMatches) {
      logger.warn('[ViteAgent] Rejected unauthorized control request.');
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  };
}

const ED25519_PKCS8_SEED_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function deriveGatewayPrivateKey(secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('Gateway signing credential must contain at least 32 characters.');
  }
  const seed = crypto.createHash('sha256')
    .update('bumpai-runner-gateway-ed25519-v1\0', 'utf8')
    .update(secret, 'utf8')
    .digest();
  return crypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_SEED_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
}

function deriveGatewayPublicKey(secret) {
  return crypto.createPublicKey(deriveGatewayPrivateKey(secret))
    .export({ format: 'der', type: 'spki' })
    .toString('base64');
}

function gatewayCanonicalRequest({ method, path, runnerId, leaseVersion, timestamp, nonce }) {
  return [String(method).toUpperCase(), path, runnerId, leaseVersion, timestamp, nonce].join('\n');
}

function createGatewayRequestSigner(secret) {
  const privateKey = deriveGatewayPrivateKey(secret);
  return function signGatewayRequest({ method, path, runnerId, leaseVersion, timestamp, nonce }) {
    const canonical = gatewayCanonicalRequest({ method, path, runnerId, leaseVersion, timestamp, nonce });
    return crypto.sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64url');
  };
}

function createGatewayAuthMiddleware({ publicKey, runnerId, leaseVersion, logger = console, now = Date.now }) {
  if (typeof publicKey !== 'string' || !publicKey) throw new Error('AGENT_GATEWAY_PUBLIC_KEY is required.');
  const verificationKey = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
  const seenNonces = new Map();

  return function requireGatewaySignature(req, res, next) {
    const timestamp = req.headers['x-agent-gateway-timestamp'];
    const nonce = req.headers['x-agent-gateway-nonce'];
    const signature = req.headers['x-agent-gateway-signature'];
    const currentTime = now();
    const timestampNumber = typeof timestamp === 'string' && /^\d{13}$/.test(timestamp) ? Number(timestamp) : NaN;
    const nonceValid = typeof nonce === 'string' && /^[A-Za-z0-9_-]{22}$/.test(nonce);
    const signatureValid = typeof signature === 'string' && /^[A-Za-z0-9_-]{80,100}$/.test(signature);

    for (const [value, expiresAt] of seenNonces) {
      if (expiresAt <= currentTime) seenNonces.delete(value);
    }
    if (!Number.isSafeInteger(timestampNumber) || Math.abs(currentTime - timestampNumber) > 10_000 ||
        !nonceValid || !signatureValid || seenNonces.has(nonce)) {
      logger.warn('[ViteAgent] Rejected unsigned, stale, or replayed gateway request.');
      return res.status(403).json({ error: 'Forbidden' });
    }

    const canonical = gatewayCanonicalRequest({
      method: req.method,
      path: req.originalUrl,
      runnerId,
      leaseVersion,
      timestamp,
      nonce,
    });
    let verified = false;
    try {
      verified = crypto.verify(
        null,
        Buffer.from(canonical, 'utf8'),
        verificationKey,
        Buffer.from(signature, 'base64url')
      );
    } catch {}
    if (!verified) {
      logger.warn('[ViteAgent] Rejected invalid gateway signature.');
      return res.status(403).json({ error: 'Forbidden' });
    }

    if (seenNonces.size >= 10_000) {
      logger.warn('[ViteAgent] Gateway replay cache limit reached.');
      return res.status(503).json({ error: 'Control plane temporarily unavailable' });
    }
    seenNonces.set(nonce, currentTime + 30_000);
    delete req.headers['x-agent-gateway-timestamp'];
    delete req.headers['x-agent-gateway-nonce'];
    delete req.headers['x-agent-gateway-signature'];
    next();
  };
}

const USER_ENV_ALLOWLIST = new Set([
  'BUMP_LOCAL_MODE',
  'BUMP_LOCAL_APP_ORIGIN',
  'BUMP_LOCAL_AUTH_API_ORIGIN',
  'CI',
  'HOME',
  'LANG',
  'LC_ALL',
  'NODE_ENV',
  'PATH',
  'PLAYWRIGHT_BROWSERS_PATH',
  'SHELL',
  'TERM',
  'TMP',
  'TMPDIR',
  'TZ',
]);

function buildUserProcessEnv(source = process.env, overrides = {}) {
  const result = {};
  for (const [name, value] of Object.entries(source)) {
    if (typeof value !== 'string') continue;
    if (USER_ENV_ALLOWLIST.has(name) || name.startsWith('npm_config_') || name.startsWith('VITE_PUBLIC_')) {
      result[name] = value;
    }
  }
  for (const [name, value] of Object.entries(overrides)) {
    if (value !== undefined && value !== null) result[name] = String(value);
  }
  return result;
}

function resolvePathWithin(root, requestedPath) {
  const resolvedRoot = require('path').resolve(root);
  const resolvedPath = require('path').resolve(resolvedRoot, requestedPath || '.');
  if (resolvedPath !== resolvedRoot && !resolvedPath.startsWith(`${resolvedRoot}${require('path').sep}`)) {
    throw new Error('Path traversal detected');
  }
  return resolvedPath;
}

function validateRestoreUrl(rawUrl, { bucket, localMode = false, localOrigin } = {}) {
  const parsed = new URL(rawUrl);
  if (parsed.username || parsed.password || parsed.hash) throw new Error('Restore URL credentials and fragments are not permitted');
  if (localMode) {
    if (!localOrigin) throw new Error('Local artifact origin is not configured');
    const origin = new URL(localOrigin);
    const localHosts = new Set(['host.docker.internal', 'host.lima.internal', 'localhost', '127.0.0.1', '[::1]']);
    if (origin.protocol !== 'http:' || !localHosts.has(origin.hostname) || parsed.origin !== origin.origin ||
        !/^\/api\/local\/artifacts\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(parsed.pathname) || parsed.search) {
      throw new Error('Restore URL does not match the local artifact service');
    }
    return parsed;
  }
  if (parsed.protocol !== 'https:') throw new Error('Restore URL must use HTTPS');
  const pathStyleHost = parsed.hostname === 'storage.googleapis.com';
  const virtualHost = bucket && parsed.hostname === `${bucket}.storage.googleapis.com`;
  if (!pathStyleHost && !virtualHost) throw new Error('Restore URL host is not permitted');
  if (!bucket) throw new Error('Restore bucket is not configured');
  if (pathStyleHost && !parsed.pathname.startsWith(`/${bucket}/`)) throw new Error('Restore URL bucket does not match this runner');
  return parsed;
}

module.exports = {
  buildUserProcessEnv,
  createAgentAuthMiddleware,
  createGatewayAuthMiddleware,
  createGatewayRequestSigner,
  deriveGatewayPublicKey,
  resolvePathWithin,
  timingSafeStringEqual,
  validateRestoreUrl,
};
