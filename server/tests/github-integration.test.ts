import './github-test-env.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ZipArchive } from 'archiver';
import { create, Parser } from 'tar';
import { openPromise } from 'yauzl';
import { readConnectorRequest } from '../../src/lib/builder/connectors.js';
import { cleanTimeline, readTimelineDetail } from '../../src/lib/builder/run-timeline.js';
import { emptyMockSnapshot } from '../../src/lib/builder/mock-store.js';
import { ServerMockBuilderClient } from '../../src/lib/builder/server-client.js';
import { connectorTimelineResult } from '../services/runTimeline.js';

import { isRunnableViteImport, prepareZipProject, safeArchivePath, includeProjectSource } from '../services/projectArchive.js';
import { convertProjectTarGzToZip } from '../services/ProjectExportService.js';
import { validGitBranch, pushCheckpoint } from '../services/github/source.js';
import { githubRequest, webhookSignatureValid } from '../services/github/client.js';
import { githubGatewayRequest, summarizeGitHub } from '../services/github/gateway.js';

test('an incoming GitHub checkpoint invalidates the iframe and keeps a ready live preview selected', () => {
  const commands: unknown[] = [];
  const client = Object.assign(Object.create(ServerMockBuilderClient.prototype), {
    listeners: new Set(),
    authenticated: true,
    projectId: 'project',
    sendWire: (message: unknown) => commands.push(message),
    snapshot: {
      ...emptyMockSnapshot('project'),
      sessionId: 'session',
      previewMode: 'live',
      podStatus: 'ready',
      hasSuccessfulBuild: true,
      livePreviewUrl: 'https://live.example.test/',
      staticPreviewUrl: 'https://static.example.test/',
    },
  });
  const event = { type: 'checkpoint_restored', source: 'github', operationId: 'first-restore', checkpointId: 'checkpoint-123' };
  client.reduceWireEvent(event);
  assert.equal(client.snapshot.checkpointRestoreId, 'first-restore');
  assert.equal(client.snapshot.checkpointRestoreSource, 'github');
  assert.equal(client.snapshot.previewMode, 'live');

  client.reduceWireEvent(event);
  assert.equal(client.snapshot.checkpointRestoreId, 'first-restore');

  client.snapshot.podStatus = 'stopped';
  client.reduceWireEvent({ ...event, operationId: 'second-restore' });
  assert.equal(client.snapshot.checkpointRestoreId, 'second-restore');
  assert.equal(client.snapshot.previewMode, 'static');
  assert.equal(client.startPreview(), true);
  assert.deepEqual(commands, [{
    type: 'start_dev_server',
    payload: { projectId: 'project', sessionId: 'session', background: false },
  }]);

  client.snapshot.podStatus = 'ready';
  client.snapshot.livePreviewUrl = null;
  assert.equal(client.startPreview(), true);
  assert.equal(commands.length, 1);
  assert.equal(client.snapshot.previewMode, 'static');
  client.reduceWireEvent({ type: 'preview_url_update', url: 'https://restored.example.test/' });
  assert.equal(client.snapshot.previewMode, 'live');
  assert.equal(client.snapshot.livePreviewUrl, 'https://restored.example.test/');
});

test('commit lookup honors the requested branch instead of silently reading main', () => {
  const input = { owner: 'test', repo: 'demo', ref: 'acceptance/branch-roundtrip', page: 2 };
  const url = new URL(githubGatewayRequest('github_commits', input).path, 'https://api.github.com');
  assert.equal(url.searchParams.get('sha'), input.ref);
  assert.equal(url.searchParams.get('page'), '2');
  assert.equal(new URL(githubGatewayRequest('github_commits', { owner: 'test', repo: 'demo' }).path, url).searchParams.has('sha'), false);
  assert.throws(() => githubGatewayRequest('github_commits', { ...input, ref: '../main' }), /valid ref/);
});

test('connector timeline uses structured endpoints, preserves consecutive calls and excludes authentication headers', () => {
  const request = githubGatewayRequest('github_pull_request', { owner: 'test', repo: 'demo', number: 7 });
  const detail = readTimelineDetail({ kind: 'connector', connector: 'GitHub API', connectionId: 'a'.repeat(24), connectionName: 'Test GitHub',
    text: 'Inspect the pull request.', method: request.method, path: request.path,
    headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer private', Cookie: 'private', 'X-Secret': 'private' } });
  assert.ok(detail?.kind === 'connector');
  assert.equal(detail.path, '/repos/test/demo/pulls/7');
  assert.deepEqual(detail.headers, { Accept: 'application/vnd.github+json' });
  assert.doesNotMatch(JSON.stringify(detail), /private|Authorization|Cookie/);
  const rows = [detail, { ...detail, path: detail.path + '/files' }, detail].map((item, index) => ({ label: 'Called connector gateway', detail: item, timestamp: new Date(1000 + index).toISOString() }));
  assert.equal(cleanTimeline(rows).length, 3);
  assert.equal((connectorTimelineResult('call_gateway_connection', { success: false, status: 'awaiting_user', timeline: detail }) as { state?: string })?.state, 'pending');
});

test('ZIP paths cannot escape their root or use platform aliases', () => {
  for (const name of ['../x', '/root', 'a/../../x', 'C:/x', 'a\\b', 'a//b', 'a/./x', 'NUL.txt', 'a/name.', 'a/space ', 'a/\0']) assert.throws(() => safeArchivePath(name), name);
  assert.equal(safeArchivePath('./src/App.tsx'), 'src/App.tsx');
  for (const name of ['.env', 'src/.env.local', '.npmrc', '.git/config', 'node_modules/a.js', 'key.pem', 'dist/bundle.js',
    '.local/share/pki/nssdb/key4.db', '.config/gcloud/credentials.db', '.ssh/id_ed25519', '.aws/credentials', '.gnupg/pubring.kbx', '.pki/nssdb/cert9.db',
    'archive-root/.LOCAL/share/pki/nssdb/key4.db']) assert.equal(includeProjectSource(name), false, name);
  for (const name of ['.env.example', '.github/workflows/test.yml', 'public/logo.png', 'package-lock.json']) assert.equal(includeProjectSource(name), true, name);
});

test('ZIP import unwraps a GitHub-style folder, preserves assets, and removes credentials', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'bump-zip-test-'));
  let prepared: Awaited<ReturnType<typeof prepareZipProject>> | undefined;
  try {
    const zip = new ZipArchive();
    const filename = path.join(temp, 'project.zip');
    const done = pipeline(zip, createWriteStream(filename));
    const manifest = JSON.stringify({ scripts: { dev: 'vite --host 0.0.0.0' }, dependencies: { react: '19', vite: '7' } });
    const lock = JSON.stringify({ lockfileVersion: 3, packages: { '': JSON.parse(manifest) } });
    for (const [name, value] of Object.entries({ 'repo-main/package.json': manifest, 'repo-main/package-lock.json': lock, 'repo-main/index.html': '<div id="root"></div>', 'repo-main/public/logo.svg': '<svg/>', 'repo-main/.env': 'SECRET=discard', 'repo-main/node_modules/lib.js': 'discard' })) zip.append(value, { name });
    await zip.finalize(); await done;
    prepared = await prepareZipProject(filename);
    assert.equal(prepared.needsMigration, false);
    const entries: string[] = [];
    const parser = new Parser({ onReadEntry(entry) { entries.push(entry.path); entry.resume(); } });
    await pipeline(prepared.open(), parser);
    assert.ok(entries.includes('./package.json')); assert.ok(entries.includes('./public/logo.svg'));
    assert.ok(!entries.some(name => name.includes('.env') || name.includes('node_modules') || name.includes('repo-main')));
  } finally { await prepared?.dispose(); await rm(temp, { recursive: true, force: true }); }
});

test('ZIP export preserves project source and omits runner directories and credentials', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'bump-zip-export-'));
  const source = path.join(temp, 'source');
  const tarball = path.join(temp, 'checkpoint.tar.gz');
  const output = path.join(temp, 'project.zip');
  const expected = ['.env.example', '.github/workflows/ci.yml', 'package-lock.json', 'public/logo.svg', 'src/App.tsx'];
  try {
    const files = [...expected, '.local/share/pki/nssdb/key4.db', 'nested/.CONFIG/gcloud/credentials.db', '.npmrc', 'src/.env.local', 'dev.pem'];
    for (const name of files) {
      const file = path.join(source, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, 'fixture');
    }
    await create({ cwd: source, file: tarball, gzip: true }, ['.']);
    await convertProjectTarGzToZip(tarball, output);
    const zip = await openPromise(output, { autoClose: false });
    try {
      const entries: string[] = [];
      for await (const entry of zip.eachEntry()) entries.push(entry.fileName);
      assert.deepEqual(entries.filter(name => !name.endsWith('/')).sort(), expected);
      assert.ok(!entries.some(name => /(?:^|\/)\.(?:local|config)\//i.test(name)));
    } finally {
      zip.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('ZIP direct restore requires the runner package manager and its selected lockfile', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'bump-vite-import-'));
  const manifest = { scripts: { dev: 'vite' }, dependencies: { react: '19', vite: '7' } };
  const save = (filename: string, value: string) => writeFile(path.join(directory, filename), value);
  try {
    await Promise.all([save('package.json', JSON.stringify(manifest)), save('index.html', '<div id="root"></div>')]);
    assert.equal(await isRunnableViteImport(directory), false, 'A lockless Vite export needs the migration starter');
    await save('package-lock.json', JSON.stringify({ lockfileVersion: 3 }));
    assert.equal(await isRunnableViteImport(directory), true);
    await save('package.json', JSON.stringify({ ...manifest, packageManager: 'pnpm@10.0.0' }));
    assert.equal(await isRunnableViteImport(directory), false);
    await save('package.json', JSON.stringify({ ...manifest, packageManager: 'bun@1.4.4' }));
    assert.equal(await isRunnableViteImport(directory), false, 'A Bun project cannot borrow the npm lockfile');
    await save('bun.lock', '{ "lockfileVersion": 1 }');
    assert.equal(await isRunnableViteImport(directory), true);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('ZIP rejects case-folding collisions and symlinks', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'bump-badzip-test-'));
  try {
    for (const kind of ['case', 'link']) {
      const zip = new ZipArchive(); const filename = path.join(temp, `${kind}.zip`); const done = pipeline(zip, createWriteStream(filename));
      if (kind === 'case') { zip.append('x', { name: 'App.tsx' }); zip.append('y', { name: 'app.tsx' }); }
      else zip.symlink('link', '../../outside');
      await zip.finalize(); await done;
      await assert.rejects(prepareZipProject(filename, false), /duplicate|link|special/);
    }
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('webhook authentication rejects changes, missing signatures and wrong secrets', () => {
  const body = Buffer.from('{"ref":"refs/heads/main"}'); const secret = 'test-fixture';
  const signature = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
  assert.equal(webhookSignatureValid(body, signature, secret), true);
  assert.equal(webhookSignatureValid(Buffer.from('changed'), signature, secret), false);
  assert.equal(webhookSignatureValid(body, signature, 'wrong'), false);
  assert.equal(webhookSignatureValid(body, undefined, secret), false);
  assert.equal(webhookSignatureValid(body, 'sha256=oops', secret), false);
});

test('branches and named gateway operations reject arbitrary destinations', () => {
  for (const branch of ['', '@', '-danger', 'a..b', 'a.lock', 'a/@{x}', 'a b', 'a/', '.hidden', 'x\\y']) assert.equal(validGitBranch(branch), false, branch);
  for (const branch of ['main', 'feature/my-change', 'bump-sync/123']) assert.equal(validGitBranch(branch), true, branch);
  assert.throws(() => githubGatewayRequest('https://evil.example'));
  assert.throws(() => githubGatewayRequest('github_file', { owner: 'test', repo: 'demo', path: '../secret' }));
  assert.throws(() => githubGatewayRequest('github_pull_request', { owner: 'test', repo: 'demo', number: -1 }));
  assert.throws(() => githubGatewayRequest('github_create_pull_request', { owner: 'test', repo: 'demo', title: 'Title', base: 'main', head: 'main' }));
  assert.equal(githubGatewayRequest('github_pull_request_files', { owner: 'test', repo: 'demo', number: 3, page: 2 }).path, '/repos/test/demo/pulls/3/files?per_page=30&page=2');
  assert.deepEqual(githubGatewayRequest('github_create_issue', { owner: 'test', repo: 'demo', title: 'Issue', body: 'Details' }).body, { title: 'Issue', body: 'Details' });
});

test('GitHub timeline and approval cards retain useful details without credentials', () => {
  const id = 'a'.repeat(24);
  const detail = readTimelineDetail({ kind: 'connector', connector: 'GitHub API', connectionId: id, connectionName: 'My API', text: 'Create issue', method: 'POST', path: '/repos/test/demo/issues', body: { title: 'Title', body: 'Description', access_token: 'secret' } });
  assert.deepEqual(detail && 'body' in detail && detail.body, { title: 'Title', body: 'Description' });
  assert.equal(readTimelineDetail({ ...detail, path: 'https://evil.test' }), undefined);
  assert.equal(readConnectorRequest({ id, kind: 'github-approval', connectionId: id, name: 'My API', description: 'Create issue', method: 'POST', path: '/repos/test/demo/issues' })?.kind, 'github-approval');
  assert.deepEqual(summarizeGitHub({ title: 'test', token: 'secret', headers: { authorization: 'secret' }, url: 'secret', number: 3 }), { title: 'test', number: 3 });
});

test('GitHub requests cannot follow redirects or force an unrelated branch update', async t => {
  const calls: { url: string; options: RequestInit }[] = [];
  const responses = [{ tree: { sha: 'tree' } }, { tree: [], truncated: false }, { sha: 'blob' }, { sha: 'tree2' }, { sha: 'commit2' }, {}];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => { calls.push({ url, options }); return new Response(JSON.stringify(responses.shift()), { status: 200, headers: { 'Content-Type': 'application/json' } }); });
  await assert.rejects(githubRequest('token', '//evil.test'), /endpoint/);
  await pushCheckpoint('token', '/repos/test/demo', 'main', 'parent', 'Test', new Map([['README.md', { data: Buffer.from('test'), mode: '100644', sha: 'new' }]]));
  assert.ok(calls.every(c => c.url.startsWith('https://api.github.com/') && c.options.redirect === 'error'));
  assert.deepEqual(JSON.parse(String(calls.at(-1)!.options.body)), { sha: 'commit2', force: false });
});
