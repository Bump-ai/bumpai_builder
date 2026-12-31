const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
  'overrides',
  'resolutions',
  'workspaces',
  'os',
  'cpu',
];

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, stableValue(value[key])]),
  );
}

function dependencyFields(value) {
  return Object.fromEntries(
    DEPENDENCY_FIELDS
      .filter((field) => value && Object.hasOwn(value, field))
      .map((field) => [field, stableValue(value[field])]),
  );
}

function normalizedLock(lock) {
  const packages = Object.fromEntries(
    Object.entries(lock.packages || {}).map(([packagePath, metadata]) => [
      packagePath,
      packagePath === ''
        ? dependencyFields(metadata)
        : stableValue(metadata),
    ]),
  );
  return stableValue({
    lockfileVersion: lock.lockfileVersion,
    requires: lock.requires,
    packages,
    dependencies: lock.dependencies,
  });
}

function dependencyFingerprint(workDirectory) {
  const manifest = JSON.parse(fs.readFileSync(path.join(workDirectory, 'package.json'), 'utf8'));
  if (usesBun(manifest)) {
    const lock = fs.readFileSync(path.join(workDirectory, 'bun.lock'), 'utf8');
    if (!lock.trim()) throw new Error('bun.lock is empty');
    const configuration = path.join(workDirectory, 'bunfig.toml');
    const config = fs.existsSync(configuration) ? fs.readFileSync(configuration, 'utf8') : '';
    return crypto.createHash('sha256').update(JSON.stringify([
      manifest.packageManager, dependencyFields(manifest), lock, config,
    ])).digest('hex');
  }
  const lock = JSON.parse(fs.readFileSync(path.join(workDirectory, 'package-lock.json'), 'utf8'));
  const payload = JSON.stringify(stableValue({
    manifest: dependencyFields(manifest),
    lock: normalizedLock(lock),
  }));
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function usesBun(manifest) {
  return typeof manifest.packageManager === 'string' && manifest.packageManager.startsWith('bun@');
}

function projectCommands(directory) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  const bun = usesBun(manifest);
  const lockfile = bun ? 'bun.lock' : 'package-lock.json';
  const executable = bun ? 'bun' : process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const shell = !bun && process.platform === 'win32';
  return {
    lockfile,
    executable,
    shell,
    script: (name, args = []) => ['run', name, ...(!bun && args.length ? ['--'] : []), ...args],
    install: (warm = false) => bun
      ? ['install', '--frozen-lockfile', '--ignore-scripts']
      : [warm ? 'install' : 'ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund',
        ...(warm ? ['--prefer-offline'] : [])],
  };
}

if (require.main === module) {
  const commands = projectCommands(process.cwd());
  dependencyFingerprint(process.cwd());
  const cache = commands.executable === 'bun'
    ? fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bump-bun-install-'))
    : undefined;
  try {
    const result = require('node:child_process').spawnSync(commands.executable, commands.install(), {
      stdio: 'inherit',
      shell: commands.shell,
      env: cache ? { ...process.env, BUN_INSTALL_CACHE_DIR: cache } : process.env,
    });
    if (result.error) console.error(result.error.message);
    process.exitCode = result.status ?? 1;
  } finally {
    if (cache) fs.rmSync(cache, { recursive: true, force: true });
  }
}

module.exports = { dependencyFingerprint, projectCommands };
