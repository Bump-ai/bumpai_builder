import { globSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const patterns = [
  'tests/*.test.{ts,mjs}',
  'tests/*.integration.mjs', // In-process DOM tests, not the service acceptance harnesses.
  'server/tests/*.test.{ts,mjs}',
  'server/agent/*.test.cjs',
  'scripts/tests/*.test.cjs',
];

export function suiteFor(file) {
  const name = path.posix.basename(file);
  if (/^runtime-(brand|favicon|images)\.test\.cjs$/.test(name)) return 'browser';
  if (name.startsWith('app-database-')) return 'database';
  if (/^(app-auth-|setup-app-auth-tool|local-app-auth-routing)/.test(name)) return 'app-auth';
  if (/^app-(function|job)-/.test(name)) return 'app-functions';
  if (/support/.test(name)) return 'support';
  if (/^(credit-policy|stripe-environment|billing-contract)\./.test(name)) return 'billing';
  if (/^(source-bundle|project-storage|run-image)\./.test(name)) return 'source-bundle';
  if (/^(profile-identity|endpoint-security|auth0-sdk-contract|published-auth-worker|worker-origin-auth|credential-broker|opencode-session|security)\./.test(name)) return 'auth';
  if (file.startsWith('server/agent/') || /^runner-/.test(name)) return 'runner';
  if (/^local-(development|published-return)\./.test(name)) return 'local-unit';
  if (file.startsWith('scripts/tests/') || /^(architecture-automation-contract|infrastructure-contract|github-dev-ci-bootstrap|deploy-release|dev-functions-release|release-packaging|template-archive|template-source|dev-data-reset)\./.test(name)) return 'release';
  return 'builder';
}

export function discoverTests(directory = root) {
  return [...new Set(globSync(patterns, { cwd: directory }))]
    .map(file => file.split(path.sep).join('/'))
    .filter(file => !file.endsWith('.integration.test.ts'))
    .sort();
}

export function selectTests(files, suite = 'default') {
  if (suite === 'default') return files.filter(file => suiteFor(file) !== 'browser');
  return files.filter(file => suiteFor(file) === suite);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const suiteArg = args.find(arg => arg.startsWith('--suite='));
  const suite = suiteArg?.slice('--suite='.length) || 'default';
  const files = selectTests(discoverTests(), suite);
  if (args.some(arg => arg !== '--list' && !arg.startsWith('--suite=')) || !files.length) {
    console.error('Usage: node scripts/test-suite.mjs [--suite=<name>] [--list]; suite must select tests.');
    process.exitCode = 1;
  } else if (args.includes('--list')) {
    console.log(files.join('\n'));
  } else {
    console.log(`Running ${files.length} ${suite} test files (no service acceptance or paid provider probes).`);
    const child = spawn(process.execPath, [
      '--import', 'tsx', '--test', '--test-concurrency=4', '--test-timeout=120000', ...files,
    ], { cwd: root, env: process.env, stdio: 'inherit', windowsHide: true });
    child.on('error', error => { console.error(error.message); process.exitCode = 1; });
    child.on('exit', code => { process.exitCode = code ?? 1; });
  }
}
