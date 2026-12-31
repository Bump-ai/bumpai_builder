import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isBackendSource, startManagedProcess, stopManagedProcess, forceStopManagedProcess } from '../scripts/local-processes.mjs';

function ready(record) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Test child did not start')), 5000);
    record.child.once('message', message => { clearTimeout(timeout); resolve(message); });
    record.child.once('error', error => { clearTimeout(timeout); reject(error); });
  });
}

test('backend watcher includes source/prompts and excludes tests and baked agent files', () => {
  for (const name of ['server.ts', 'services/PublishService.ts', 'local/routes.ts', 'prompts/react_vite_context.md']) assert.equal(isBackendSource(name), true, name);
  for (const name of ['tests/local-storage.integration.test.ts', 'agent/vite-agent.js', 'services/example.test.ts', 'services/example.spec.js', 'tmp.log', undefined]) assert.equal(isBackendSource(name), false, String(name));
});

test('graceful restart waits for a child to finish saving and marks its exit expected', async () => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'bump-local-drain-'));
  const checkpoint = path.join(temporary, 'checkpoint');
  let expectedAtExit = false;
  const child = startManagedProcess('test API', ['--input-type=module', '-e', `
    import fs from 'node:fs';
    process.on('SIGTERM', () => setTimeout(() => { fs.writeFileSync(process.env.CHECKPOINT, 'saved'); process.exit(0); }, 100));
    process.send('ready');
    setInterval(() => {}, 1000);
  `], { env: { ...process.env, CHECKPOINT: checkpoint }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }, record => { expectedAtExit = record.expectedExit; });
  try {
    await ready(child);
    await stopManagedProcess(child, 2000);
    assert.equal(await fs.readFile(checkpoint, 'utf8'), 'saved');
    assert.equal(expectedAtExit, true);
    assert.equal(child.child.exitCode, 0);
  } finally {
    forceStopManagedProcess(child);
    await fs.rm(temporary, { recursive: true, force: true });
  }
});

test('shutdown forcibly ends an unresponsive child after its grace period', async () => {
  const child = startManagedProcess('stuck child', ['-e', "process.on('SIGTERM',()=>{});process.send('ready');setInterval(()=>{},1000)"], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  try {
    await ready(child);
    await stopManagedProcess(child, 50);
    assert.equal(child.child.signalCode, 'SIGKILL');
  } finally { forceStopManagedProcess(child); }
});

test('shutdown removes a descendant that outlives its parent', { skip: process.platform === 'win32' }, async () => {
  const child = startManagedProcess('parent with worker', ['--input-type=module', '-e', `
    import {spawn} from 'node:child_process';
    const worker = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});process.send('ready');setInterval(()=>{},1000)"], {stdio:['ignore','ignore','ignore','ipc']});
    worker.once('message', () => process.send(worker.pid));
    process.on('SIGTERM', () => process.exit(0));
    setInterval(()=>{},1000);
  `], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  try {
    const descendantPid = await ready(child);
    await stopManagedProcess(child, 2000);
    assert.throws(() => process.kill(descendantPid, 0), error => error.code === 'ESRCH');
  } finally { forceStopManagedProcess(child); }
});

test('Windows Next.js cleanup ends the compiler tree without injecting backend IPC hooks', { skip: process.platform !== 'win32' }, async () => {
  const child = startManagedProcess('Next.js', ['--input-type=module', '-e', `
    import {spawn} from 'node:child_process';
    if (process.execArgv.includes('--import')) process.exit(2);
    const worker = spawn(process.execPath, ['-e', "process.send('ready');setInterval(()=>{},1000)"], {stdio:['ignore','ignore','ignore','ipc']});
    worker.once('message', () => process.send(worker.pid));
    setInterval(()=>{},1000);
  `], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  try {
    const workerPid = await ready(child);
    await stopManagedProcess(child, 2000);
    assert.throws(() => process.kill(workerPid, 0), error => error.code === 'ESRCH');
  } finally { forceStopManagedProcess(child); }
});
