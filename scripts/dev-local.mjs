import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { root, localDirectory, localEnvironment, compose } from './local-env.mjs';
import { isBackendSource, startManagedProcess, stopManagedProcess, forceStopManagedProcess } from './local-processes.mjs';
import { localProcessEnvironment, readLocalSupabaseOAuthCredentials } from './local-supabase-oauth.mjs';

const env = localEnvironment();
for (const port of [env.BUMP_LOCAL_WEB_PORT, env.BUMP_LOCAL_API_PORT, env.BUMP_LOCAL_BROKER_PORT, env.BUMP_LOCAL_CONTENT_PORT]) {
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', () => reject(new Error(`Port ${port} is already in use. Stop the prior local stack or edit its port in .local/env.`)));
    probe.listen(Number(port), '0.0.0.0', () => probe.close(resolve));
  });
}
await compose(['up', '-d', '--wait'], env);
const children = new Map();
const ownedProcesses = new Set();
const statePath = path.join(localDirectory, 'processes.json');
const shutdownPath = path.join(localDirectory, 'shutdown-request.json');
const shutdownToken = randomUUID();
const shutdownWatcher = setInterval(() => {
  try {
    const request = JSON.parse(fs.readFileSync(shutdownPath, 'utf8'));
    if (request.launcher === process.pid && request.shutdownToken === shutdownToken) {
      fs.rmSync(shutdownPath, { force: true });
      void stop();
    }
  } catch { /* No shutdown request for this launcher. */ }
}, 250);
shutdownWatcher.unref();
let stopping = false;
let watcher;
let debounceTimer;
let restarting = false;
let reloadPending = false;
let backendReady = false;
const watcherStartedAt = Date.now();

function saveProcessState() {
  if (stopping) return;
  const temporary = `${statePath}.${process.pid}.tmp`;
  const state = { launcher: process.pid, shutdownToken, children: [...children.values()].filter(record => !record.exited).map(record => record.child.pid) };
  fs.writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(temporary, statePath);
}

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  clearInterval(shutdownWatcher);
  watcher?.close();
  clearTimeout(debounceTimer);
  const force = setTimeout(() => {
    for (const record of ownedProcesses) forceStopManagedProcess(record);
  }, 35_000);
  try {
    await Promise.all([...ownedProcesses].map(async record => {
      try { await stopManagedProcess(record); }
      finally { ownedProcesses.delete(record); }
    }));
  } catch (error) {
    console.error('Local process cleanup failed:', error.message);
    code = 1;
  } finally {
    clearTimeout(force);
    fs.rmSync(statePath, { force: true });
    process.exit(code);
  }
}

function start(label, args, additions = {}, oauth = null) {
  if (stopping) return null;
  const childEnvironment = localProcessEnvironment({ ...env, ...additions }, label === 'credential broker' ? 'broker' : 'app', oauth);
  const record = startManagedProcess(label, args, { cwd: root, env: childEnvironment, stdio: 'inherit' }, (exited, code, detail) => {
    saveProcessState();
    if (stopping || exited.expectedExit) return;
    console.error(`${label} exited (${code ?? detail}).`);
    if (label === 'Next.js') void stop(code || 1);
    else console.error('Fix the backend source and save it to restart the API and credential broker.');
  });
  children.set(label, record);
  ownedProcesses.add(record);
  record.closed.then(() => {
    if (!record.expectedExit && !stopping) {
      void stopManagedProcess(record).catch(error => { console.error(error); void stop(1); }).finally(() => ownedProcesses.delete(record));
    }
  });
  saveProcessState();
  return record;
}

async function waitForBackend(record, url) {
  const deadline = Date.now() + 60_000;
  while (!stopping && Date.now() < deadline) {
    if (record.exited) throw new Error(`${record.label} exited before it became ready`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return;
    } catch { /* The old listener may still be closing or the replacement starting. */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (!stopping) throw new Error(`Timed out waiting for ${record.label}`);
}

async function startBackend() {
  const oauth = readLocalSupabaseOAuthCredentials(path.join(localDirectory, 'supabase-oauth.json'));
  const api = start('API', ['--import', 'tsx', 'server/server.ts'], { PORT: env.BUMP_LOCAL_API_PORT });
  if (!api) return;
  // Reserve the API port before the broker opens outbound sockets. On Windows,
  // an outbound ephemeral socket can otherwise claim the API's fixed port.
  await waitForBackend(api, `${env.BUMP_LOCAL_API_ORIGIN}/api/internal/health`);
  const broker = start('credential broker', ['--import', 'tsx', 'server/credential-broker.ts'], { PORT: env.BUMP_LOCAL_BROKER_PORT }, oauth);
  if (broker) await waitForBackend(broker, `http://127.0.0.1:${env.BUMP_LOCAL_BROKER_PORT}/healthz`);
}

async function restartBackend() {
  if (stopping || restarting || !backendReady || !reloadPending) return;
  restarting = true;
  try {
    while (reloadPending && !stopping) {
      reloadPending = false;
      console.log('\nBackend source changed. Saving runner checkpoints before restarting the API and credential broker…');
      const previous = ['API', 'credential broker'].map(label => children.get(label)).filter(Boolean);
      await Promise.all(previous.map(record => stopManagedProcess(record)));
      for (const record of previous) ownedProcesses.delete(record);
      if (stopping) return;
      // Edits received while draining are already included in this new boot.
      reloadPending = false;
      try {
        await startBackend();
        if (!stopping) console.log('Local API and credential broker reloaded.');
      } catch (error) {
        console.error(`Backend reload failed: ${error.message}. Save a backend source file to retry.`);
      }
    }
  } finally {
    restarting = false;
  }
}

process.on('SIGINT', () => { void stop(); });
process.on('SIGTERM', () => { void stop(); });
watcher = fs.watch(path.join(root, 'server'), { recursive: true }, (_event, filename) => {
  if (!isBackendSource(filename) || stopping) return;
  // Windows can deliver a delayed event for a file that predates this launcher.
  // Restarting the API for that event aborts an active Build request.
  try {
    const source = path.join(root, 'server', String(filename));
    if (fs.statSync(source).mtimeMs < watcherStartedAt) return;
  } catch { return; }
  console.log(`Backend source changed: ${filename}`);
  reloadPending = true;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => { void restartBackend().catch(error => { console.error(error); void stop(1); }); }, 350);
});
watcher.on('error', error => { console.error('Backend watcher failed:', error.message); void stop(1); });

try {
  await startBackend();
} catch (error) {
  console.error(error.message);
  await stop(1);
}
if (!stopping) {
  backendReady = true;
  start('Next.js', ['node_modules/next/dist/bin/next', 'dev', '-p', env.BUMP_LOCAL_WEB_PORT, '-H', '127.0.0.1'], {});
  console.log(`\nBump local: ${env.BUMP_LOCAL_APP_ORIGIN}`);
  console.log('Sign in as owner@bump.local / BumpLocal123!');
  console.log('Backend source changes restart the API and broker; Next.js handles frontend changes.');
  if (reloadPending) void restartBackend().catch(error => { console.error(error); void stop(1); });
}
