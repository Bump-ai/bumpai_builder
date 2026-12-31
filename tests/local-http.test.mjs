import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { localHttpFetch } from '../scripts/local-http.mjs';

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => error ? reject(error) : resolve());
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('local content requests preserve Host and return redirects and cookies unchanged', async (t) => {
  let requests = 0;
  const origin = await listen(t, (req, res) => {
    requests++;
    assert.equal(req.headers.host, 'preview-project.bump.localhost:3102');
    assert.equal(req.url, '/nested/route?tab=tasks');
    res.writeHead(302, {
      location: 'http://app.bump.localhost:3100/auth/login',
      'set-cookie': ['preview=first; HttpOnly; Path=/', 'handoff=second; HttpOnly; Path=/'],
    });
    res.end('Continue to login');
  });
  const response = await localHttpFetch(`${origin}/nested/route?tab=tasks`, {
    headers: { Host: 'preview-project.bump.localhost:3102' },
  });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), 'http://app.bump.localhost:3100/auth/login');
  assert.deepEqual(response.headers.getSetCookie(), [
    'preview=first; HttpOnly; Path=/', 'handoff=second; HttpOnly; Path=/',
  ]);
  assert.equal(await response.text(), 'Continue to login');
  assert.equal(requests, 1, 'Redirects must not cause a second request');
});

test('local content requests retain binary bytes and HEAD responses and respect cancellation', async (t) => {
  const bytes = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  const origin = await listen(t, (req, res) => {
    if (req.url === '/wait') return;
    res.writeHead(200, { 'content-type': 'application/wasm' });
    res.end(bytes);
  });
  const response = await localHttpFetch(`${origin}/module.wasm`);
  assert.equal(response.headers.get('content-type'), 'application/wasm');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  const head = await localHttpFetch(`${origin}/module.wasm`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  await assert.rejects(localHttpFetch(`${origin}/wait`, { signal: AbortSignal.timeout(20) }), { name: 'AbortError' });
});
