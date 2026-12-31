import { spawn, spawnSync } from 'node:child_process';

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

export function isBackendSource(filename) {
  if (!filename) return false;
  const relative = String(filename).replaceAll('\\', '/');
  if (relative.split('/').some(part => ['agent', 'tests', 'node_modules', '.git'].includes(part))) return false;
  return /\.(?:ts|tsx|js|mjs|cjs|json|md|txt)$/.test(relative) && !/\.(?:test|spec)\.[^.]+$/.test(relative);
}

function signalGroup(record, signal) {
  try {
    if (record.windowsTree && record.child.pid && !record.exited) {
      spawnSync('taskkill', ['/PID', String(record.child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10_000 });
      return;
    }
    if (record.group && record.child.pid) process.kill(-record.child.pid, signal);
    else record.child.kill(signal);
  } catch (error) { if (error.code !== 'ESRCH') throw error; }
}

function groupExists(record) {
  if (!record.group || !record.child.pid) return false;
  try { process.kill(-record.child.pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

/** Direct Node children receive SIGTERM first, so their own drain can finish. */
export function startManagedProcess(label, args, options, onExit = () => {}) {
  const group = process.platform !== 'win32';
  // Next forks compiler workers and propagates its Node preload flags. Keep
  // the backend IPC adapter out of that worker protocol; terminate its frontend
  // tree together on Windows. Backend children still drain through IPC.
  const windowsTree = !group && label === 'Next.js';
  const managedOptions = { ...options, detached: group };
  if (!group && !windowsTree) {
    const stdio = options.stdio ?? 'pipe';
    managedOptions.stdio = Array.isArray(stdio) ? [...stdio] : [stdio, stdio, stdio];
    if (!managedOptions.stdio.includes('ipc')) managedOptions.stdio.push('ipc');
    args = ['--import', new URL('./local-process-signals.mjs', import.meta.url).href, ...args];
  }
  const child = spawn(process.execPath, args, managedOptions);
  const record = { label, child, group, windowsTree, expectedExit: false, exited: false, stopping: null, closed: null };
  record.closed = new Promise(resolve => {
    child.once('error', error => { record.exited = true; onExit(record, 1, error); });
    child.once('exit', (code, signal) => { record.exited = true; onExit(record, code, signal); });
    child.once('close', resolve);
  });
  return record;
}

export function stopManagedProcess(record, graceMilliseconds = 35_000) {
  if (record.stopping) return record.stopping;
  record.expectedExit = true;
  record.stopping = (async () => {
    let deadline;
    if (!record.exited) {
      if (process.platform === 'win32' && !record.windowsTree && record.child.connected) {
        record.child.send({ type: 'bump-local-shutdown' }, error => {
          if (error && !record.exited) signalGroup(record, 'SIGKILL');
        });
      } else signalGroup(record, 'SIGTERM');
      await Promise.race([
        record.closed,
        new Promise(resolve => { deadline = setTimeout(() => { signalGroup(record, 'SIGKILL'); resolve(); }, graceMilliseconds); }),
      ]);
      clearTimeout(deadline);
    }
    await record.closed;
    // Next's compiler workers and subprocesses must not outlive their owner.
    // This runs after the API has finished checkpointing its Docker runners.
    if (groupExists(record)) {
      signalGroup(record, 'SIGTERM');
      const deadline = Date.now() + 1_000;
      while (groupExists(record) && Date.now() < deadline) await delay(25);
      if (groupExists(record)) {
        signalGroup(record, 'SIGKILL');
        const killedDeadline = Date.now() + 1_000;
        while (groupExists(record) && Date.now() < killedDeadline) await delay(25);
      }
    }
  })();
  return record.stopping;
}

export function forceStopManagedProcess(record) {
  record.expectedExit = true;
  signalGroup(record, 'SIGKILL');
}
