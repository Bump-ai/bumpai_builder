import { gzip, gunzip } from 'node:zlib';
import { isUtf8 } from 'node:buffer';
import { promisify } from 'node:util';
import { Parser } from 'tar';
import type { Readable } from 'node:stream';
import { storage, getBucketName, getCheckpointPrefix } from './checkpoints/config.js';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

export const SOURCE_BUNDLE_MAX_BYTES = 20 * 1024 * 1024;
export const SOURCE_BUNDLE_TARGET_BYTES = 16 * 1024 * 1024;
export const SOURCE_FILE_MAX_BYTES = 1024 * 1024;
export const SOURCE_ARCHIVE_MAX_BYTES = 256 * 1024 * 1024;
export const SOURCE_MAX_ENTRIES = 20_000;
export const SOURCE_MAX_EXPANDED_BYTES = 512 * 1024 * 1024;

const OMITTED_DIRECTORIES = new Set([
  '.bumpai', '.git', '.next', '.parcel-cache', '.turbo', 'build', 'coverage',
  'dist', 'node_modules', 'out', 'tmp', 'vendor', '.cache', '.local'
]);
const OMITTED_FILES = new Set(['package-lock.json', 'bun.lock']);

const SECRET_FILE = /(^|\/)(?:\.env(?:\..*)?|\.npmrc|.*\.(?:key|pem|p12|pfx|crt|cer|der|jks|keystore))$/i;
const CODE_EXTENSIONS = new Set(['cjs', 'css', 'html', 'js', 'jsx', 'mjs', 'scss', 'ts', 'tsx', 'vue']);

export interface SourceBundleFile {
  path: string;
  name: string;
  content: string;
  language?: string;
  sizeBytes: number;
}

export interface SourceBundleOmission {
  path: string;
  sizeBytes: number;
  reason: string;
}

export interface SourceBundle {
  schemaVersion: 1;
  projectId: string;
  checkpointId: string | null;
  generation: string;
  files: SourceBundleFile[];
  omittedFileCount: number;
  omitted: SourceBundleOmission[];
  truncated: boolean;
}

interface Candidate {
  path: string;
  content: string;
  sizeBytes: number;
  priority: number;
}

function normalizedPath(value: string): string | null {
  const path = value.replaceAll('\\', '/').replace(/^\.\//, '');
  if (!path || path.startsWith('/') || path.split('/').some((part) => part === '..' || part === '')) return null;
  return path;
}

function extension(path: string): string {
  const name = path.split('/').pop() || path;
  const index = name.lastIndexOf('.');
  return index === -1 ? '' : name.slice(index + 1).toLowerCase();
}

function languageFor(path: string): string | undefined {
  const ext = extension(path);
  return ext || undefined;
}

function excludedDirectory(path: string): boolean {
  return path.split('/').some((part) => OMITTED_DIRECTORIES.has(part.toLowerCase()));
}

function excludedFile(path: string): boolean {
  return OMITTED_FILES.has((path.split('/').pop() || path).toLowerCase());
}

function isTextCandidate(content: Buffer): boolean {
  return !content.includes(0) && isUtf8(content);
}

function priorityFor(path: string): number {
  const ext = extension(path);
  if (path.startsWith('src/') || CODE_EXTENSIONS.has(ext)) return 0;
  if (['json', 'toml', 'yaml', 'yml', 'html', 'md'].includes(ext)) return 1;
  return 2;
}

function baseBundle(projectId: string, checkpointId: string | null, generation: string): SourceBundle {
  return {
    schemaVersion: 1,
    projectId,
    checkpointId,
    generation,
    files: [],
    omittedFileCount: 0,
    omitted: [],
    truncated: false,
  };
}

function addOmission(bundle: SourceBundle, omission: SourceBundleOmission): void {
  bundle.omittedFileCount += 1;
  if (bundle.omitted.length < 250) bundle.omitted.push(omission);
  bundle.truncated = true;
}

function serializedSize(bundle: SourceBundle): number {
  return Buffer.byteLength(JSON.stringify(bundle), 'utf8');
}

function selectCandidates(
  projectId: string,
  checkpointId: string | null,
  generation: string,
  candidates: Candidate[],
  omissions: SourceBundleOmission[],
): SourceBundle {
  const bundle = baseBundle(projectId, checkpointId, generation);
  const selected = [...candidates].sort((left, right) => left.priority - right.priority || left.path.localeCompare(right.path));
  const omittedByPath = new Map(omissions.map((omission) => [omission.path, omission]));

  for (const candidate of selected) {
    const file: SourceBundleFile = {
      path: candidate.path,
      name: candidate.path.split('/').pop() || candidate.path,
      content: candidate.content,
      language: languageFor(candidate.path),
      sizeBytes: candidate.sizeBytes,
    };
    bundle.files.push(file);
    if (serializedSize(bundle) > SOURCE_BUNDLE_TARGET_BYTES) {
      bundle.files.pop();
      addOmission(bundle, { path: candidate.path, sizeBytes: candidate.sizeBytes, reason: 'browser_bundle_limit' });
    }
  }

  for (const omission of omissions) addOmission(bundle, omission);
  for (const omission of omittedByPath.values()) {
    if (!bundle.omitted.some((item) => item.path === omission.path)) addOmission(bundle, omission);
  }
  if (serializedSize(bundle) > SOURCE_BUNDLE_MAX_BYTES) {
    bundle.omitted = bundle.omitted.slice(0, 25);
    bundle.omittedFileCount = Math.max(bundle.omittedFileCount, bundle.omitted.length);
  }
  return bundle;
}

export async function buildSourceBundleFromTar(
  stream: Readable,
  projectId: string,
  checkpointId: string | null,
  generation: string,
): Promise<SourceBundle> {
  const candidates: Candidate[] = [];
  const omissions: SourceBundleOmission[] = [];
  const seen = new Set<string>();
  let entries = 0;
  let expandedBytes = 0;
  const parser = new Parser({ gzip: true, strict: true });

  const parsed = new Promise<void>((resolve, reject) => {
    parser.on('error', reject);
    parser.on('end', resolve);
    parser.on('entry', (entry) => {
      entries += 1;
      const rawPath = String(entry.path);
      const path = normalizedPath(String(entry.path));
      const sizeBytes = Number(entry.size || 0);
      expandedBytes += Number.isSafeInteger(sizeBytes) ? sizeBytes : SOURCE_MAX_EXPANDED_BYTES + 1;
      if (entries > SOURCE_MAX_ENTRIES || expandedBytes > SOURCE_MAX_EXPANDED_BYTES) {
        entry.resume();
        reject(new Error('Project archive exceeds source inspection limits'));
        return;
      }
      // Tar archives contain explicit directory markers such as `./src/`.
      // They are not source files and should not inflate the omitted-file
      // count (or make the UI report a truncated bundle).
      const directoryEntry = entry.type === 'Directory' || rawPath.endsWith('/');
      if (!path || seen.has(path)) {
        entry.resume();
        if (!path && !directoryEntry) omissions.push({ path: rawPath, sizeBytes, reason: 'unsafe_path' });
        else if (path && !directoryEntry && seen.has(path)) omissions.push({ path, sizeBytes, reason: 'duplicate_path' });
        return;
      }
      seen.add(path);
      if (entry.type !== 'File' && entry.type !== 'OldFile') {
        entry.resume();
        if (entry.type === 'SymbolicLink' || entry.type === 'Link') omissions.push({ path, sizeBytes, reason: 'link_not_allowed' });
        return;
      }
      if (excludedDirectory(path)) {
        entry.resume();
        omissions.push({ path, sizeBytes, reason: 'generated_or_dependency_directory' });
        return;
      }
      if (excludedFile(path)) {
        entry.resume();
        omissions.push({ path, sizeBytes, reason: 'dependency_manifest' });
        return;
      }
      if (SECRET_FILE.test(path)) {
        entry.resume();
        omissions.push({ path, sizeBytes, reason: 'secret_file' });
        return;
      }
      if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > SOURCE_FILE_MAX_BYTES) {
        entry.resume();
        omissions.push({ path, sizeBytes, reason: sizeBytes > SOURCE_FILE_MAX_BYTES ? 'file_limit' : 'empty_file' });
        return;
      }

      const chunks: Buffer[] = [];
      entry.on('data', (chunk: Buffer) => chunks.push(chunk));
      entry.on('end', () => {
        const content = Buffer.concat(chunks);
        if (!isTextCandidate(content)) {
          omissions.push({ path, sizeBytes, reason: 'binary_file' });
          return;
        }
        candidates.push({ path, content: content.toString('utf8'), sizeBytes, priority: priorityFor(path) });
      });
    });
    stream.on('error', reject);
    stream.pipe(parser);
  });

  await parsed;
  return selectCandidates(projectId, checkpointId, generation, candidates, omissions);
}

export async function readCachedSourceBundle(path: string, generation: string): Promise<SourceBundle | null> {
  const file = storage.bucket(getBucketName()).file(path);
  try {
    const [metadata] = await file.getMetadata();
    if (String(metadata.metadata?.sourceGeneration || '') !== generation) return null;
    const [payload] = await file.download();
    const json = await gunzipAsync(payload);
    return JSON.parse(json.toString('utf8')) as SourceBundle;
  } catch {
    return null;
  }
}

export async function cacheSourceBundle(path: string, bundle: SourceBundle): Promise<void> {
  const file = storage.bucket(getBucketName()).file(path);
  const payload = await gzipAsync(Buffer.from(JSON.stringify(bundle), 'utf8'));
  try {
    await file.save(payload, {
      contentType: 'application/json',
      resumable: false,
      metadata: { metadata: { sourceGeneration: bundle.generation } },
      preconditionOpts: { ifGenerationMatch: 0 },
    });
  } catch (error: any) {
    if (error?.code !== 412) throw error;
  }
}

export function sourceObjectPaths(userId: string, projectId: string, checkpointId: string | null): { archive: string; bundle: string } {
  const safeUserId = userId.replace(/\|/g, '_');
  if (checkpointId) {
    const prefix = getCheckpointPrefix(userId, projectId);
    return {
      archive: `${prefix}${checkpointId}/project.tar.gz`,
      bundle: `${prefix}${checkpointId}/source-view-v2.json.gz`,
    };
  }
  const prefix = `projects/user-${safeUserId}/project-${projectId}/`;
  return { archive: `${prefix}project.tar.gz`, bundle: `${prefix}source-view-v2.json.gz` };
}
