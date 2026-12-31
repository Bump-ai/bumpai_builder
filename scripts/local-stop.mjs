import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { compose, localDirectory, localEnvironment, run } from './local-env.mjs';

const env = localEnvironment();
const statePath = path.join(localDirectory, 'processes.json');
if (fs.existsSync(statePath)) {
  const { launcher, shutdownToken } = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  let alive = false;
  if (Number.isInteger(launcher) && launcher > 0) {
    try { process.kill(launcher, 0); alive = true; }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  if (alive && typeof shutdownToken === 'string') {
    // A per-launch token targets the actual launcher without POSIX `ps` or
    // terminating a Windows process before it saves its runners.
    console.log('Stopping the local app and saving runner checkpoints…');
    const requestPath = path.join(localDirectory, 'shutdown-request.json');
    fs.writeFileSync(requestPath, JSON.stringify({ launcher, shutdownToken }), { mode: 0o600 });
    const deadline = Date.now() + 40_000;
    while (fs.existsSync(statePath) && Date.now() < deadline) {
      let current;
      try { current = JSON.parse(fs.readFileSync(statePath, 'utf8')); }
      catch (error) { if (error.code === 'ENOENT') break; throw error; }
      if (current.shutdownToken !== shutdownToken) throw new Error('A different local launcher started while stopping. Retry local:stop.');
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    if (fs.existsSync(statePath)) throw new Error('The local app is still stopping. Inspect its terminal before retrying.');
  } else if (alive) {
    if (process.platform === 'win32') throw new Error('This launcher predates Windows graceful shutdown. Stop it in its terminal, then run local:stop again.');
    const command = spawnSync('ps', ['-p', String(launcher), '-o', 'command='], { encoding: 'utf8' }).stdout || '';
    if (!command.includes('scripts/dev-local.mjs')) throw new Error('The saved launcher PID belongs to another process. Inspect .local/processes.json.');
    console.log('Stopping the local app and saving runner checkpoints…');
    try { process.kill(launcher, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    const deadline = Date.now() + 40_000;
    while (Date.now() < deadline) {
      try { process.kill(launcher, 0); } catch { break; }
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    try { process.kill(launcher, 0); throw new Error('The local app is still stopping. Inspect its terminal before retrying.'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  fs.rmSync(statePath, { force: true });
}
// Also drain surviving containers after an interrupted launcher. Uses the same
// private state directory and project ownership labels as normal shutdown.
await run(process.execPath, ['--import', 'tsx', 'server/local/stop.ts'], env);
if (process.argv.includes('--services')) await compose(['down'], env);
console.log('Local app stopped. Saved projects and service volumes are preserved.');
