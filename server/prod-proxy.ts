// File: server/prod-proxy.ts
import http from 'http';
import httpProxy from 'http-proxy';

const proxy = httpProxy.createProxyServer({
  ws: true,
  xfwd: true, // CRITICAL: Passes "X-Forwarded-For" headers so Auth0 knows the real domain
  proxyTimeout: 120000, // 2 minutes
  timeout: 120000 
});

// Ports where your services are running
const NEXT_PORT = 3000;
const API_PORT = 3001;
const PROXY_PORT = 8080;

function serviceIsHealthy(port: number, path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const healthRequest = http.get(
      {
        hostname: '127.0.0.1',
        port,
        path,
        timeout: 1500,
      },
      (healthResponse) => {
        healthResponse.resume();
        resolve(
          healthResponse.statusCode !== undefined &&
          healthResponse.statusCode >= 200 &&
          healthResponse.statusCode < 400
        );
      },
    );

    healthRequest.on('timeout', () => {
      healthRequest.destroy();
      resolve(false);
    });
    healthRequest.on('error', () => resolve(false));
  });
}

const server = http.createServer((req, res) => {
  const url = req.url || '';
  const domain = process.env.DOMAIN_NAME?.trim().toLowerCase();
  const forwardedHost = req.headers['x-forwarded-host'];
  const rawHost = Array.isArray(forwardedHost)
    ? forwardedHost[0]
    : forwardedHost || req.headers.host || '';
  const hostname = rawHost.split(',')[0].trim().split(':')[0].toLowerCase();

  if (url === '/healthz') {
    void Promise.all([
      serviceIsHealthy(NEXT_PORT, '/'),
      serviceIsHealthy(API_PORT, '/api/internal/health'),
    ]).then(([nextHealthy, apiHealthy]) => {
      const healthy = nextHealthy && apiHealthy;
      res.writeHead(healthy ? 200 : 503, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({
        status: healthy ? 'ok' : 'unavailable',
        next: nextHealthy ? 'ok' : 'unavailable',
        api: apiHealthy ? 'ok' : 'unavailable',
      }));
    });
    return;
  }

  if (domain && hostname === `www.${domain}`) {
    res.writeHead(308, { Location: `https://${domain}${url}` });
    res.end();
    return;
  }

  // -------------------------------------------------------------
  // 1. Auth0 Routes -> MUST go to Next.js (Port 3000)
  // -------------------------------------------------------------
  if (url.startsWith('/api/auth')) {
    proxy.web(req, res, { target: `http://127.0.0.1:${NEXT_PORT}` });
  }

  // -------------------------------------------------------------
  // 2. File Uploads -> Stream directly to Express without buffering
  // -------------------------------------------------------------
  else if (req.method === 'POST' && /^\/api\/projects\/import\/?(?:\?|$)/.test(url)
      && process.env.ZIP_IMPORT_WORKER_ENABLED === 'true' && process.env.BUMPAI_ENVIRONMENT === 'prod') {
    proxy.web(req, res, {
      target: 'http://zip-import.bumpai-platform.svc.cluster.local',
      changeOrigin: true,
      proxyTimeout: 180000,
    });
  }
  else if (url.startsWith('/api/uploads')) {
    proxy.web(req, res, {
        target: `http://127.0.0.1:${API_PORT}`,
        // Essential to prevent hanging on chunked multipart uploads
        buffer: req
    });
  }

  // -------------------------------------------------------------
  // 3. Application API Routes -> Go to Express (Port 3001)
  // -------------------------------------------------------------
  else if (url.startsWith('/api')) {
    proxy.web(req, res, {
        target: `http://127.0.0.1:${API_PORT}`
    });
  }

  // -------------------------------------------------------------
  // 4. Frontend Pages -> Go to Next.js (Port 3000)
  // -------------------------------------------------------------
  else {
    proxy.web(req, res, { target: `http://127.0.0.1:${NEXT_PORT}` });
  }
});

// Handle WebSockets (For Builder/AI)
server.on('upgrade', (req, socket, head) => {
  // All WebSockets go to Express (API)
  proxy.ws(req, socket, head, { target: `http://127.0.0.1:${API_PORT}` });
});

// Error handling to prevent crash on proxy errors
proxy.on('error', (err, req, res) => {
  console.error('[Proxy Error]', err);
  if (res && 'writeHead' in res && !res.headersSent) {
    res.writeHead(502, {
      'Content-Type': 'text/plain',
      'Cache-Control': 'no-store',
      'CDN-Cache-Control': 'no-store',
    });
    res.end('Upstream service unavailable');
  }
});

console.log(`🚀 Production Proxy running on port ${PROXY_PORT}`);
server.listen(PROXY_PORT);
