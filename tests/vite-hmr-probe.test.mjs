import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';

test('probe validates Origin/token/subprotocol, receives updates and pong, and redacts tokens', async () => {
  const token = 'do-not-output-this-vite-token-canary';
  let base;
  const server = http.createServer((req, res) => {
    assert.equal(req.url, '/@vite/client');
    res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
    res.end(`const wsToken = "${token}"; const hmrTimeout = 100;`);
  });
  const origins = [];
  const wss = new WebSocketServer({ server, verifyClient(info, callback) {
    origins.push(info.origin);
    assert.equal(info.req.headers['sec-websocket-protocol'], 'vite-hmr');
    callback(new URL(info.req.url, base).searchParams.get('token') === token, 403);
  } });
  let keepalives = 0;
  wss.on('connection', socket => {
    socket.on('message', bytes => {
      assert.deepEqual(JSON.parse(bytes.toString()), { type: 'ping' });
      keepalives++;
    });
    socket.send(JSON.stringify({ type: 'connected' }));
    socket.send(JSON.stringify({ type: 'update', updates: [{ type: 'js-update', path: '/src/App.tsx', acceptedPath: '/src/App.tsx' }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  try {
    const child = spawn(process.execPath, ['scripts/diagnose-vite-hmr.mjs', '--url', base, '--duration', '1', '--invalid-token-control'], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', bytes => { output += bytes; });
    child.stderr.on('data', bytes => { output += bytes; });
    const [code] = await once(child, 'exit');
    assert.equal(code, 0, output);
    assert.ok(!output.includes(token), 'diagnostics must never expose the token');
    assert.deepEqual(origins, [base, base]);
    const events = output.trim().split(/\r?\n/).map(line => JSON.parse(line));
    assert.equal(events.find(event => event.event === 'invalid_token_rejected').status, 403);
    assert.equal(events.find(event => event.event === 'upgrade').status, 101);
    assert.equal(events.find(event => event.event === 'hmr_update').updates[0].path, '/src/App.tsx');
    assert.ok(events.some(event => event.event === 'pong'));
    assert.ok(events.some(event => event.event === 'final_pong'));
    assert.ok(keepalives >= 5, 'probe must repeat Vite keepalives using the served client interval');
    assert.deepEqual(Object.fromEntries(Object.entries(events.at(-1)).filter(([key]) => ['ok', 'connected', 'pong', 'updates'].includes(key))), { ok: true, connected: true, pong: true, updates: 1 });
  } finally {
    for (const socket of wss.clients) socket.terminate();
    await new Promise(resolve => wss.close(resolve));
    await new Promise(resolve => server.close(resolve));
  }
});
