import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Parser } from 'tar';
import { getVerifiedRestoreArtifact } from '../checkpoints/restoreArtifact.js';
import { includeProjectSource, prepareZipProject, safeArchivePath, ZIP_UPLOAD_LIMIT } from '../projectArchive.js';
import { GitHubError, githubRequest } from './client.js';

type FileEntry = { data: Buffer; mode: '100644' | '100755'; sha: string };
type TreeEntry = { path: string; type: string; mode: string; sha: string | null };
export const repoPath = (owner: string, name: string) => `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

export function validGitBranch(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 120 && value !== '@' && !value.startsWith('-') &&
    !/[\x00-\x20\x7f~^:?*\[\\]/.test(value) && !value.includes('..') && !value.includes('@{') &&
    value.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock'));
}

export async function readProjectSnapshot(userId: string, projectId: string, checkpoint: string) {
  const artifact = await getVerifiedRestoreArtifact(userId, projectId, checkpoint);
  const files = new Map<string, FileEntry>();
  let size = 0;
  let expanded = 0;
  let entries = 0;
  const parser = new Parser({ strict: true });
  parser.on('entry', entry => {
    expanded += entry.size;
    if (++entries > 40_000 || expanded > 512 * 1024 * 1024) {
      parser.abort(new GitHubError('The project contains too much source to sync.', 413));
      return;
    }
    if (entry.type !== 'File' && entry.type !== 'OldFile') return entry.resume();
    let filename;
    try { filename = safeArchivePath(entry.path); }
    catch (error) { parser.abort(error as Error); return; }
    if (!includeProjectSource(filename)) return entry.resume();
    size += entry.size;
    if (size > 80 * 1024 * 1024 || entry.size > 50 * 1024 * 1024) {
      parser.abort(new GitHubError('The project source exceeds the Git sync size limit.', 413));
      return;
    }
    const chunks: Buffer[] = [];
    entry.on('data', (data: Buffer) => chunks.push(Buffer.from(data)));
    entry.on('end', () => {
      const data = Buffer.concat(chunks);
      const sha = createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
      files.set(filename, { data, sha, mode: (entry.mode ?? 0) & 0o111 ? '100755' : '100644' });
    });
    entry.resume();
  });
  await pipeline(artifact.file.createReadStream(), parser);
  return files;
}

export async function githubHead(token: string, repo: string, branch: string) {
  const ref = await githubRequest<{ object: { sha: string } }>(token, `${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
  return ref.object.sha;
}

export async function githubCommit(token: string, repo: string, sha: string) {
  return githubRequest<{ sha: string; message: string; tree: { sha: string } }>(token, `${repo}/git/commits/${encodeURIComponent(sha)}`);
}

export async function pushCheckpoint(token: string, repo: string, branch: string, parent: string, message: string, files: Map<string, FileEntry>) {
  const prior = await githubCommit(token, repo, parent);
  const remote = await githubRequest<{ tree: TreeEntry[]; truncated: boolean }>(token, `${repo}/git/trees/${prior.tree.sha}?recursive=1`);
  if (remote.truncated) throw new GitHubError('The GitHub source tree exceeds the sync limit.', 413);
  const blobs = remote.tree.filter(entry => entry.type === 'blob');
  const existing = new Map(blobs.map(entry => [entry.path, entry]));
  const tree: TreeEntry[] = blobs.filter(entry => includeProjectSource(entry.path) && !files.has(entry.path))
    .map(entry => ({ path: entry.path, mode: entry.mode, type: 'blob', sha: null }));
  const changed = [...files].filter(([name, file]) => existing.get(name)?.sha !== file.sha || existing.get(name)?.mode !== file.mode);
  for (let offset = 0; offset < changed.length; offset += 6) {
    tree.push(...await Promise.all(changed.slice(offset, offset + 6).map(async ([name, file]) => {
      const { sha } = await githubRequest<{ sha: string }>(token, `${repo}/git/blobs`, 'POST', { encoding: 'base64', content: file.data.toString('base64') });
      return { path: name, type: 'blob', mode: file.mode, sha };
    })));
  }
  if (!tree.length) return parent;
  const nextTree = await githubRequest<{ sha: string }>(token, `${repo}/git/trees`, 'POST', { base_tree: prior.tree.sha, tree });
  const commit = await githubRequest<{ sha: string }>(token, `${repo}/git/commits`, 'POST', { message, tree: nextTree.sha, parents: [parent] });
  await githubRequest(token, `${repo}/git/refs/heads/${encodeURIComponent(branch)}`, 'PATCH', { sha: commit.sha, force: false });
  return commit.sha;
}

export async function downloadGitHubSnapshot(token: string, repo: string, sha: string) {
  const archive = await fetch(`https://api.github.com${repo}/zipball/${encodeURIComponent(sha)}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Bump-AI' },
    redirect: 'manual', signal: AbortSignal.timeout(30_000),
  });
  const location = archive.headers.get('location');
  if (!location || ![301, 302, 303, 307, 308].includes(archive.status)) throw new GitHubError('GitHub could not download this commit.', 409);
  const url = new URL(location);
  if (url.protocol !== 'https:' || url.hostname !== 'codeload.github.com' || url.username || url.password || url.port) throw new GitHubError('GitHub returned an unexpected download address.', 502);
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
  if (!response.ok || !response.body) throw new GitHubError('GitHub could not download this commit.', 409);
  const temporary = await mkdtemp(path.join(tmpdir(), 'bump-git-'));
  try {
    let received = 0;
    const limit = new Transform({ transform(chunk, _encoding, next) {
      received += chunk.length;
      next(received > ZIP_UPLOAD_LIMIT ? new GitHubError('The GitHub archive is too large to sync.', 413) : undefined, chunk);
    } });
    const zipPath = path.join(temporary, 'source.zip');
    await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>), limit, createWriteStream(zipPath));
    return await prepareZipProject(zipPath, false);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
