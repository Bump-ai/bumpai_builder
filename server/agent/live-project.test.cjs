'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { sourceState, recordVerifiedBuild, editablePath, saveSourceFile, checkLiveProject } = require('./live-project');

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bump-live-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries({ 'package.json': '{}', 'package-lock.json': '{}', 'src/App.tsx': 'export const App = () => <p>Hello</p>;', 'index.html': '<div id="root"></div>' })) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  const req = createRequire(path.join(process.cwd(), 'package.json'));
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  fs.symlinkSync(path.dirname(req.resolve('typescript/package.json')), path.join(root, 'node_modules/typescript'), 'dir');
  return root;
}

test('text edits stay on fast verification; dependency/config changes require a full build', async t => {
  const root = fixture(t);
  recordVerifiedBuild(root, sourceState(root));
  fs.writeFileSync(path.join(root, 'src/App.tsx'), 'export const App = () => <p>New words</p>;');
  let requests = 0;
  const check = () => checkLiveProject(root, { fetch: async () => { requests++; return new Response('module'); } });
  assert.deepEqual((await check()).errors, []);
  assert.equal((await check()).fullBuildRequired, false);
  assert.ok(requests > 0, 'Vite transforms are exercised even without a bundle');
  fs.writeFileSync(path.join(root, 'package.json'), '{"dependencies":{"new-library":"1.0.0"}}');
  assert.equal((await check()).fullBuildRequired, true);
  recordVerifiedBuild(root, sourceState(root));
  fs.writeFileSync(path.join(root, 'vite.config.ts'), 'export default {};');
  assert.equal((await check()).fullBuildRequired, true);
  recordVerifiedBuild(root, sourceState(root));
  fs.mkdirSync(path.join(root, 'src/integrations/bump'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/integrations/bump/client.ts'), 'export {};');
  assert.equal((await check()).fullBuildRequired, true, 'maintained backend integrations retain strict checks');
});

test('Tailwind partial styles are not compiled outside their real import graph', async t => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, 'src/styles'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/styles/partial.css'), '.glass { @apply bg-background/80; }');
  const requested = [];
  const result = await checkLiveProject(root, { fetch: async url => {
    requested.push(url);
    assert.ok(!url.endsWith('/src/styles/partial.css'));
    return new Response('export const module = true;');
  } });
  assert.equal(result.success, true);
  assert.ok(requested.some(url => url.endsWith('/src/App.tsx')));
});

test('broken syntax and failed Vite transforms are detected, then clear after repair', async t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'src/App.tsx'), 'export const App = () => <p>broken;');
  const syntax = await checkLiveProject(root, { fetch: async () => { throw Error('Should not request invalid syntax'); } });
  assert.equal(syntax.success, false);
  assert.match(syntax.errors.join('\n'), /src\/App.tsx/);
  fs.writeFileSync(path.join(root, 'src/App.tsx'), 'export const App = () => <p>Fixed</p>;');
  const imports = await checkLiveProject(root, { fetch: async () => new Response('Failed to resolve import missing', { status: 500 }) });
  assert.equal(imports.success, false);
  assert.match(imports.errors.join('\n'), /Failed to resolve import/);
  const fixed = await checkLiveProject(root, { fetch: async () => new Response('ok') });
  assert.equal(fixed.success, true);
});

test('untracked changes and deletion change the revision; incomplete packages remain checkpointable', t => {
  const root = fixture(t);
  const initial = sourceState(root);
  fs.writeFileSync(path.join(root, 'src/new.ts'), 'export const answer = 42;');
  const added = sourceState(root);
  assert.notEqual(added.revision, initial.revision);
  fs.unlinkSync(path.join(root, 'src/new.ts'));
  assert.equal(sourceState(root).revision, initial.revision);
  fs.writeFileSync(path.join(root, 'package.json'), '{incomplete');
  assert.match(sourceState(root).revision, /^[a-f0-9]{64}$/);
  fs.unlinkSync(path.join(root, 'package-lock.json'));
  assert.match(sourceState(root).revision, /^[a-f0-9]{64}$/);
});

test('source comparison follows Git file changes without treating commits, staging, or timestamps as edits', t => {
  const root = fixture(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Checkpoint Test', '-c', 'user.email=test@example.invalid', ...args],
    { cwd: root, stdio: 'pipe', windowsHide: true });
  git('init', '-q');
  const baseline = sourceState(root).revision;
  git('add', '.');
  git('commit', '-qm', 'Baseline');
  assert.equal(sourceState(root).revision, baseline);
  fs.writeFileSync(path.join(root, 'src/App.tsx'), 'export const App = () => <p>Edited</p>;');
  const edited = sourceState(root).revision;
  assert.notEqual(edited, baseline);
  git('add', 'src/App.tsx');
  assert.equal(sourceState(root).revision, edited);
  git('commit', '-qm', 'Edit');
  assert.equal(sourceState(root).revision, edited, 'a clean git status still differs from the saved baseline');
  fs.utimesSync(path.join(root, 'src/App.tsx'), new Date(), new Date());
  assert.equal(sourceState(root).revision, edited);
  fs.writeFileSync(path.join(root, 'src/untracked.ts'), 'export const added = true;');
  assert.notEqual(sourceState(root).revision, edited);
  fs.unlinkSync(path.join(root, 'src/untracked.ts'));
  assert.equal(sourceState(root).revision, edited);
  fs.unlinkSync(path.join(root, 'src/App.tsx'));
  assert.notEqual(sourceState(root).revision, edited);
});

test('compare-and-save rejects stale editors and protected files without overwriting source', t => {
  const root = fixture(t);
  const original = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  assert.equal(saveSourceFile(root, { path: 'src/App.tsx', expectedContent: original, content: 'first editor' }).status, 200);
  assert.equal(saveSourceFile(root, { path: 'src/App.tsx', expectedContent: original, content: 'stale editor' }).status, 409);
  assert.equal(fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8'), 'first editor');
  for (const file of ['../outside.ts', '/tmp/code.ts', '.env', '.bumpai/config.json', 'node_modules/library.ts', 'secret.pem', 'src/../App.tsx', 'src/a\0.ts']) assert.equal(editablePath(file), false, file);
  fs.linkSync(path.join(root, 'src/App.tsx'), path.join(root, 'linked.ts'));
  assert.equal(saveSourceFile(root, { path: 'linked.ts', expectedContent: 'first editor', content: 'bad' }).status, 400);
});

test('a source change during verification cannot receive a successful build receipt', t => {
  const root = fixture(t);
  const before = sourceState(root);
  fs.writeFileSync(path.join(root, 'src/App.tsx'), 'changed during build');
  assert.throws(() => recordVerifiedBuild(root, before), /changed during/);
  assert.equal(fs.existsSync(path.join(root, '.bumpai/verified-build.json')), false);
});
