import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';
const reservation = createServer().listen(0, '127.0.0.1');
await once(reservation, 'listening'); const port = reservation.address().port;
await new Promise(resolve => reservation.close(resolve));
const token = randomBytes(32).toString('hex');
const origin = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['--import', 'tsx', 'server/website-import-worker.ts'], {
  cwd: new URL('../', import.meta.url), windowsHide: true,
  env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, NODE_ENV: 'test', PORT: String(port), WEBSITE_IMPORT_WORKER_TOKEN: token, WEBSITE_IMPORT_WORKER_CONCURRENCY: '3' },
  stdio: ['ignore', 'ignore', 'pipe'],
});
let diagnostic = ''; child.stderr.on('data', chunk => { diagnostic += String(chunk).slice(0, 1500); });
try {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('Worker failed to start: ' + diagnostic);
    try { if ((await fetch(origin + '/health')).ok) break; } catch { /* Startup only; no source requests. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal((await fetch(origin + '/health')).status, 200);
  const call = (body, authorized = true) => fetch(origin + '/crawl', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(authorized ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  assert.equal((await call({}, false)).status, 403);
  assert.equal((await call({ operation: 'shell' })).status, 400);
  const privateTarget = await call({ operation: 'discover', url: 'https://127.0.0.1/', candidates: [] });
  assert.equal(privateTarget.status, 422);
  assert.match((await privateTarget.json()).error, /public HTTPS hostname/);
  console.log('PASS isolated worker startup, authentication, schema rejection and private-target rejection. No source HTTP requests were made.');
} finally { child.kill(); await once(child, 'exit').catch(() => {}); }
