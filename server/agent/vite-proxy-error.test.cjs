const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const net = require('node:net');
const test = require('node:test');
const express = require('express');
const httpProxy = require('http-proxy');
const { handleViteProxyError } = require('./vite-proxy-error');
const { sendLoadingPage } = require('./preview-loading-page');

test('Vite connection failure closes real upgrade sockets while the proxy stays healthy and HTTP gets its loading page', { timeout: 10_000 }, async t => {
  const reserved = net.createServer();
  reserved.listen(0, '127.0.0.1');
  await once(reserved, 'listening');
  const unavailablePort = reserved.address().port;
  await new Promise(resolve => reserved.close(resolve));
  const app = express();
  const proxy = httpProxy.createProxyServer({ target: `http://127.0.0.1:${unavailablePort}`, ws: true });
  let socketFailures = 0;
  let loadingPages = 0;
  proxy.on('error', (_error, _request, response) => {
    if (response instanceof net.Socket) socketFailures++;
    handleViteProxyError(response, res => {
      loadingPages++;
      sendLoadingPage(res);
    });
  });
  app.get('/healthz', (_req, res) => res.json({ status: 'ok' }));
  app.use((req, res) => proxy.web(req, res));
  const server = app.listen(0, '127.0.0.1');
  server.on('upgrade', (req, socket, head) => proxy.ws(req, socket, head));
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); proxy.close(); }));
  const port = server.address().port;
  const upgrade = () => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port, path: '/', headers: {
      Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': Buffer.from('the sample nonce').toString('base64'),
    } });
    request.once('error', error => { if (error.code === 'ECONNRESET') resolve(); else reject(error); });
    request.once('response', () => reject(new Error('An upgrade failure must not receive an HTTP loading page')));
    request.once('upgrade', (_res, socket) => { socket.destroy(); reject(new Error('Unavailable Vite cannot upgrade')); });
    request.end();
  });
  // HMR retries while dependency installation restarts Vite must be harmless.
  await Promise.all([upgrade(), upgrade(), upgrade()]);
  assert.equal(socketFailures, 3);
  assert.equal(loadingPages, 0);
  const page = await fetch(`http://127.0.0.1:${port}/`, { headers: { Connection: 'close' } });
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const loadingPage = await page.text();
  assert.match(loadingPage, /Waiting for preview/);
  assert.match(loadingPage, /Bump AI/);
  assert.match(loadingPage, /http-equiv="refresh" content="3"/);
  assert.equal(loadingPages, 1);
  const health = await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { Connection: 'close' } });
  assert.deepEqual(await health.json(), { status: 'ok' });
});

test('partial HTTP responses terminate without sending a second page and closed sockets stay closed', () => {
  let destroyed = 0;
  let pages = 0;
  const partial = { headersSent: true, status() { assert.fail('Cannot send headers twice'); }, send() {}, destroy() { destroyed++; } };
  handleViteProxyError(partial, () => { pages++; });
  handleViteProxyError({ destroyed: true, destroy() { assert.fail('Already closed'); } }, () => { pages++; });
  handleViteProxyError(undefined, () => { pages++; });
  assert.equal(destroyed, 1);
  assert.equal(pages, 0);
});
