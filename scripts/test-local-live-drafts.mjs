import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
const name = 'bumpai-live-draft-acceptance-' + Date.now();
const evidencePath = path.resolve('.local/live-draft-acceptance/runner-acceptance.json');
fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
const environment = { ...process.env, AGENT_SECRET: randomBytes(32).toString('hex') };
function docker(args, timeout = 30000) {
  const result = spawnSync('docker', args, { env: environment, encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
  if (result.status !== 0) throw Error((result.stderr || result.stdout || result.error?.message || 'Docker failed').slice(-6000));
  return result.stdout;
}
try {
  const mounts = ['vite-agent.js', 'live-project.js', 'verify-project-build.js', 'auth-router-order.js'].flatMap(file => ['--mount', `type=bind,source=${path.resolve('server/agent', file)},target=/agent/${file === 'vite-agent.js' ? 'server.js' : file},readonly`]);
  docker(['run', '--detach', '--name', name, '-e', 'AGENT_SECRET', ...mounts, process.env.BUMP_LOCAL_RUNNER_IMAGE || 'bumpai-local-runner:dev']);
  docker(['cp', 'scripts/fixtures/live-draft-runner.cjs', name + ':/tmp/live-acceptance.cjs']);
  const evidence = docker(['exec', name, 'node', '/tmp/live-acceptance.cjs'], 300000);
  fs.writeFileSync(evidencePath, evidence);
  process.stdout.write(evidence);
} finally { docker(['rm', '--force', name]); }
