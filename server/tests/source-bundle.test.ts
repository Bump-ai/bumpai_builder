import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tar from 'tar';
import { Readable } from 'node:stream';
import {
  buildSourceBundleFromTar,
  SOURCE_BUNDLE_MAX_BYTES,
} from '../services/sourceBundle.js';
import { ProjectSourceError, projectSourcePath, resolveProjectSourceFile } from '../services/projectFileSource.js';
import { FileChangeTracker } from '../services/fileChangeTracker.js';

test('one-file reads prefer ready runner contents and never wake a sleeping runner', async () => {
  const saved = { files: [{ path: 'src/App.tsx', content: 'saved' }] } as any;
  let liveReads = 0;
  let savedReads = 0;
  const readers = {
    readLive: async () => { liveReads++; return 'current'; },
    readSaved: async () => { savedReads++; return saved; },
  };
  assert.deepEqual(await resolveProjectSourceFile('src/App.tsx', { liveReady: true, ...readers }), { content: 'current', source: 'runner' });
  assert.equal(savedReads, 0);
  assert.deepEqual(await resolveProjectSourceFile('src/App.tsx', { liveReady: false, ...readers }), { content: 'saved', source: 'checkpoint' });
  assert.equal(liveReads, 1);
  assert.equal(savedReads, 1);
  assert.equal((await resolveProjectSourceFile('src/App.tsx', {
    ...readers, liveReady: true, readLive: async () => { throw new Error('Lease drained'); },
  })).source, 'checkpoint');
  await assert.rejects(resolveProjectSourceFile('src/App.tsx', {
    ...readers, liveReady: true, readLive: async () => { throw new ProjectSourceError('Deleted', 404); },
  }), { status: 404 });
  assert.equal(savedReads, 2, 'an authoritative runner deletion cannot resurrect saved content');
});

test('selected-file paths cannot escape the app directory', () => {
  assert.equal(projectSourcePath('.\\src\\App.tsx'), 'src/App.tsx');
  for (const value of [null, '', '/etc/passwd', '../secret', 'src/../../secret', 'C:\\secret', 'src//file', 'src/./file', 'a\nfile']) {
    assert.throws(() => projectSourcePath(value), { status: 400 });
  }
});

test('file changes are invalidated after matching tool results, including parallel writes', () => {
  const changes = new FileChangeTracker();
  changes.track([
    { id: 'a', name: 'create_file', args: { path: 'src/A.tsx' } },
    { id: 'b', name: 'replace_in_file', args: { filePath: 'src/B.tsx' } },
    { id: 'read', name: 'read_file', args: { path: 'src/A.tsx' } },
  ]);
  assert.equal(changes.complete('read'), undefined);
  assert.equal(changes.complete('b'), 'src/B.tsx');
  assert.equal(changes.complete('a'), 'src/A.tsx');
  assert.equal(changes.complete('a'), undefined, 'duplicate results do not invalidate twice');
});

async function archiveFixture(files: Record<string, string | Buffer>): Promise<Buffer> {
  const root = await mkdtemp(join(tmpdir(), 'bumpai-source-bundle-'));
  const archive = join(root, 'project.tar.gz');
  try {
    for (const [path, content] of Object.entries(files)) {
      const target = join(root, path);
      await mkdir(join(target, '..'), { recursive: true });
      await writeFile(target, content);
    }
    await tar.c({ cwd: root, gzip: true, file: archive }, Object.keys(files));
    return await readFile(archive);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('source bundle keeps readable source and excludes secrets, binaries, and dependencies', async () => {
  const archive = await archiveFixture({
    'src/App.tsx': 'export default function App() { return <main>Hello</main>; }\n',
    'README.md': '# demo\n',
    '.env': 'GEMINI_API_KEY=do-not-send\n',
    'node_modules/pkg/index.js': 'module.exports = 1;\n',
    'public/logo.png': Buffer.from([137, 80, 78, 71, 0, 1, 2]),
    'public/empty.txt': '',
  });
  const bundle = await buildSourceBundleFromTar(Readable.from(archive), 'project-1', 'checkpoint-1', 'generation-1');

  assert.deepEqual(bundle.files.map((file) => file.path), ['src/App.tsx', 'README.md']);
  assert.equal(bundle.files[0]?.content.includes('Hello'), true);
  assert.equal(bundle.omitted.some((file) => file.reason === 'secret_file'), true);
  assert.equal(bundle.omitted.some((file) => file.reason === 'generated_or_dependency_directory'), true);
  assert.equal(bundle.omitted.some((file) => file.reason === 'binary_file'), true);
  assert.equal(bundle.omittedFileCount, 4);
}
);

test('source bundle applies a browser-sized cap and reports omitted files', async () => {
  const files: Record<string, string> = {};
  for (let index = 0; index < 24; index += 1) {
    files[`src/large-${index.toString().padStart(2, '0')}.ts`] = 'x'.repeat(900_000);
  }
  const archive = await archiveFixture(files);
  const bundle = await buildSourceBundleFromTar(Readable.from(archive), 'project-2', null, 'generation-2');

  assert.equal(bundle.truncated, true);
  assert.equal(bundle.omittedFileCount > 0, true);
  assert.equal(Buffer.byteLength(JSON.stringify(bundle), 'utf8') <= SOURCE_BUNDLE_MAX_BYTES, true);
});

test('source bundle excludes host runtime directories and does not count directory markers', async () => {
  const archive = await archiveFixture({
    'src/App.tsx': 'export default function App() { return <main>Hello</main>; }\n',
    '.cache/fontconfig/CACHEDIR.TAG': 'This is a cache directory.\n',
    '.cache/fontconfig/abcd-le64.cache-11': Buffer.from([0, 1, 2]),
    '.local/share/pki/nssdb/pkcs11.txt': 'library=\n',
    '.local/share/pki/nssdb/key4.db': Buffer.from([0, 1, 2]),
  });
  const bundle = await buildSourceBundleFromTar(Readable.from(archive), 'project-runtime', null, 'generation-runtime');

  assert.deepEqual(bundle.files.map((file) => file.path), ['src/App.tsx']);
  assert.equal(bundle.omittedFileCount, 4);
  assert.equal(bundle.omitted.every((file) => !file.path.endsWith('/')), true);
  assert.equal(bundle.omitted.every((file) => file.reason === 'generated_or_dependency_directory'), true);
  assert.equal(bundle.omitted.some((file) => file.path.includes('.cache')), true);
  assert.equal(bundle.omitted.some((file) => file.path.includes('.local')), true);
});

test('source bundle hides package lockfiles from the browser code view', async () => {
  const archive = await archiveFixture({
    'src/App.tsx': 'export default function App() { return <main>Hello</main>; }\n',
    'package-lock.json': '{"name":"private-project","packages":{}}\n',
  });
  const bundle = await buildSourceBundleFromTar(Readable.from(archive), 'project-lockfile', null, 'generation-lockfile');

  assert.deepEqual(bundle.files.map((file) => file.path), ['src/App.tsx']);
  assert.deepEqual(bundle.omitted, [{
    path: 'package-lock.json',
    sizeBytes: 41,
    reason: 'dependency_manifest',
  }]);
});
