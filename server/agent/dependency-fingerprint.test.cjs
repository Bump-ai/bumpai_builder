const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { dependencyFingerprint, projectCommands } = require('./dependency-fingerprint.js');

function project(name, version = '1.0.0', dependencyVersion = '1.0.0') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bumpai-deps-'));
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name,
    version,
    scripts: { dev: 'vite' },
    dependencies: { example: dependencyVersion },
  }));
  fs.writeFileSync(path.join(directory, 'package-lock.json'), JSON.stringify({
    name,
    version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name, version, dependencies: { example: dependencyVersion } },
      'node_modules/example': {
        version: dependencyVersion,
        resolved: `https://registry.npmjs.org/example/-/example-${dependencyVersion}.tgz`,
        integrity: `sha512-${dependencyVersion}`,
      },
    },
  }));
  return directory;
}

test('dependency fingerprint ignores project identity and scripts', (t) => {
  const warm = project('temp-project');
  const restored = project('renamed-user-project', '9.9.9');
  t.after(() => {
    fs.rmSync(warm, { recursive: true, force: true });
    fs.rmSync(restored, { recursive: true, force: true });
  });
  assert.equal(dependencyFingerprint(warm), dependencyFingerprint(restored));
});

test('dependency fingerprint changes with the resolved dependency graph', (t) => {
  const warm = project('temp-project');
  const restored = project('temp-project', '1.0.0', '2.0.0');
  t.after(() => {
    fs.rmSync(warm, { recursive: true, force: true });
    fs.rmSync(restored, { recursive: true, force: true });
  });
  assert.notEqual(dependencyFingerprint(warm), dependencyFingerprint(restored));
});

test('Bun is opt-in and uses its own frozen lock and script arguments', (t) => {
  const directory = project('temp-project');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const manifest = path.join(directory, 'package.json');
  const lock = path.join(directory, 'bun.lock');
  fs.writeFileSync(lock, '{"lockfileVersion":2}');
  assert.equal(projectCommands(directory).lockfile, 'package-lock.json');

  const original = dependencyFingerprint(directory);
  fs.writeFileSync(manifest, JSON.stringify({
    ...JSON.parse(fs.readFileSync(manifest, 'utf8')),
    packageManager: 'bun@1.4.4',
  }));
  const bun = projectCommands(directory);
  assert.equal(bun.lockfile, 'bun.lock');
  assert.deepEqual(bun.install(true), ['install', '--frozen-lockfile', '--ignore-scripts']);
  assert.deepEqual(bun.script('build', ['--base=./']), ['run', 'build', '--base=./']);
  assert.notEqual(dependencyFingerprint(directory), original);
  const bunFingerprint = dependencyFingerprint(directory);
  fs.writeFileSync(lock, '{"lockfileVersion":2,"packages":{}}');
  assert.notEqual(dependencyFingerprint(directory), bunFingerprint);
  fs.unlinkSync(lock);
  assert.throws(() => dependencyFingerprint(directory), /bun\.lock/);
});
