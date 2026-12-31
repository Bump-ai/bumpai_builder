const express = require('express');
const fs = require('fs');
const http = require('http');
const httpProxy = require('http-proxy');
const crypto = require('crypto');
const { createAgentAuthMiddleware, createGatewayRequestSigner } = require('./security');
const { createTrafficGate } = require('./traffic-gate');

const PORT = Number(process.env.PORT || 3000);
const AGENT_PORT = Number(process.env.AGENT_INTERNAL_PORT || 3001);
const SECRET_FILE = process.env.AGENT_SECRET_FILE || '/var/run/secrets/bumpai/agent-secret';
const RUNNER_ID = process.env.RUNNER_ID || '';
const RUNNER_LEASE_VERSION = process.env.RUNNER_LEASE_VERSION || '';

function readControlCredential() {
  let credential;
  try {
    credential = fs.readFileSync(SECRET_FILE, 'utf8').trim();
  } catch (error) {
    throw new Error(`Unable to read the runner control credential file: ${error.code || 'unknown error'}`);
  }
  if (credential.length < 32) throw new Error('Runner control credential must contain at least 32 characters.');
  return credential;
}

function backendIsHealthy() {
  return new Promise((resolve) => {
    const request = http.get({ hostname: '127.0.0.1', port: AGENT_PORT, path: '/healthz', timeout: 1500 }, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
  });
}

function backendPreviewIsReady() {
  return new Promise((resolve) => {
    const request = http.get({ hostname: '127.0.0.1', port: AGENT_PORT, path: '/', timeout: 5000 }, (response) => {
      const contentType = response.headers['content-type'] || '';
      response.resume();
      resolve(response.statusCode === 200 && contentType.includes('text/html'));
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
  });
}

const credential = readControlCredential();
const signGatewayRequest = createGatewayRequestSigner(credential);
const app = express();
const trafficGate = createTrafficGate(backendPreviewIsReady);

app.get('/healthz', async (_req, res) => {
  const healthy = await backendIsHealthy();
  res.status(healthy ? 200 : 503).json({ status: healthy ? 'ok' : 'starting' });
});

app.use('/_agent', createAgentAuthMiddleware({
  secret: credential,
  runnerId: RUNNER_ID,
  leaseVersion: RUNNER_LEASE_VERSION,
}));

// Traffic is disabled on every boot and can only be enabled by an authenticated
// controller after Mongo has committed the ACTIVE lease. User code cannot read
// the gateway credential or call this endpoint successfully.
app.post('/_agent/gateway/traffic', express.json({ limit: '1kb' }), async (req, res) => {
  const result = await trafficGate.setAllowed(req.body?.allowed);
  if (!result.success) {
    const error = result.status === 409 ? 'Runner preview is not ready' : 'allowed must be a boolean';
    return res.status(result.status).json({ error });
  }
  return res.json({ success: true, allowed: result.allowed });
});

// The untrusted container never receives the platform credential or fencing
// headers. It is intentionally allowed to operate only on its own filesystem
// and processes; the gateway is the sole externally reachable control plane.
app.use((req, _res, next) => {
  delete req.headers['x-agent-secret'];
  delete req.headers['x-runner-id'];
  delete req.headers['x-runner-lease-version'];
  if (req.path.startsWith('/_agent')) {
    const timestamp = String(Date.now());
    const nonce = crypto.randomBytes(16).toString('base64url');
    req.headers['x-agent-gateway-timestamp'] = timestamp;
    req.headers['x-agent-gateway-nonce'] = nonce;
    req.headers['x-agent-gateway-signature'] = signGatewayRequest({
      method: req.method,
      path: req.originalUrl,
      runnerId: RUNNER_ID,
      leaseVersion: RUNNER_LEASE_VERSION,
      timestamp,
      nonce,
    });
  }
  next();
});

app.use((req, res, next) => {
  if (!req.path.startsWith('/_agent') && !trafficGate.isAllowed()) {
    return res.status(503).set('retry-after', '2').json({
      error: 'Runner development environment is not active'
    });
  }
  return next();
});

const proxy = httpProxy.createProxyServer({
  target: `http://127.0.0.1:${AGENT_PORT}`,
  changeOrigin: false,
  proxyTimeout: 3_600_000,
  timeout: 3_600_000,
});
proxy.on('error', (_error, _req, response) => {
  if (response && typeof response.writeHead === 'function' && !response.headersSent) {
    response.writeHead(502).end('Runner is starting');
  } else if (response && typeof response.destroy === 'function') {
    response.destroy();
  }
});
app.use((req, res) => proxy.web(req, res));

const server = app.listen(PORT, () => {
  console.log(`[RunnerGateway] Authenticated gateway listening on port ${PORT}.`);
});

server.on('upgrade', (req, socket, head) => {
  if ((req.url || '').startsWith('/_agent')) {
    socket.destroy();
    return;
  }
  if (!trafficGate.isAllowed()) {
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
    return;
  }
  delete req.headers['x-agent-secret'];
  delete req.headers['x-runner-id'];
  delete req.headers['x-runner-lease-version'];
  proxy.ws(req, socket, head);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
