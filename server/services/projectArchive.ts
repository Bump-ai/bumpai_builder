import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { create, extract } from 'tar';
import { openPromise } from 'yauzl';
import { getBucketName, storage } from './checkpoints/config.js';

export const ZIP_UPLOAD_LIMIT = 250_000_000;
const MAX_ENTRIES = 20_000;
const MAX_EXPANDED_BYTES = 512 * 1024 * 1024;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const excludedDirectories = new Set(['.git', '.bumpai', '.next', '.turbo', '.cache', '.local', '.config', '.ssh', '.aws', '.gnupg', '.pki', 'node_modules', 'dist', 'build', 'coverage', 'out', '__macosx']);
const credentialFile = /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.ds_store|.*\.(?:pem|key|p12|pfx|jks|keystore))$/i;

export class ProjectArchiveError extends Error {}

export function safeArchivePath(filename: string): string {
  const normalized = filename.replace(/^\.\//, '').replace(/\/$/, '');
  if (!normalized || normalized.length > 1024 || /[\\:\x00-\x1f\x7f]/.test(normalized)) throw new ProjectArchiveError('The archive contains an unsafe file path.');
  const parts = normalized.split('/');
  if (parts.length > 32 || parts.some(part => !part || part === '.' || part === '..' || /[ .]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new ProjectArchiveError('The archive contains an unsafe file path.');
  }
  return normalized;
}

export function includeProjectSource(filename: string): boolean {
  const parts = filename.split('/');
  const leaf = parts.at(-1)!;
  return !parts.some(part => excludedDirectories.has(part.toLowerCase())) &&
    (!credentialFile.test(leaf) || /^\.env\.(?:example|sample|template)$/i.test(leaf));
}

async function unpackZip(zipPath: string, target: string) {
  const zip = await openPromise(zipPath, { autoClose: false, strictFileNames: true });
  const seen = new Set<string>();
  let expanded = 0;
  let fileCount = 0;
  try {
    if (zip.entryCount > MAX_ENTRIES) throw new ProjectArchiveError('The archive contains too many files.');
    for await (const entry of zip.eachEntry()) {
      const name = safeArchivePath(entry.fileName);
      if (entry.fileName.endsWith('/') || !includeProjectSource(name)) continue;
      const kind = (entry.externalFileAttributes >>> 16) & 0o170000;
      if (kind && kind !== 0o100000) throw new ProjectArchiveError('The archive contains a link or special file.');
      const key = name.normalize('NFC').toLowerCase();
      if (seen.has(key)) throw new ProjectArchiveError('The archive contains duplicate file names.');
      seen.add(key);
      fileCount++;
      expanded += entry.uncompressedSize;
      if (expanded > MAX_EXPANDED_BYTES || entry.uncompressedSize > MAX_FILE_BYTES) throw new ProjectArchiveError('The archive is too large when unpacked.');
      const destination = path.join(target, ...name.split('/'));
      await mkdir(path.dirname(destination), { recursive: true });
      await pipeline(await zip.openReadStreamPromise(entry), createWriteStream(destination, { flags: 'wx' }));
      if (entry.externalFileAttributes & (0o100 << 16)) await chmod(destination, 0o755);
    }
  } finally {
    zip.close();
  }
  if (!fileCount) throw new ProjectArchiveError('The archive contains no project source files.');
}

export async function isRunnableViteImport(directory: string) {
  try {
    const names = await readdir(directory);
    const manifest = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
    const compatible = names.includes('index.html') &&
      Boolean(manifest.dependencies?.react || manifest.devDependencies?.react) &&
      Boolean(manifest.dependencies?.vite || manifest.devDependencies?.vite) &&
      typeof manifest.scripts?.dev === 'string' && /^vite(?:\s+--[a-z][a-z0-9-]*(?:\s+[a-z0-9.:/_-]+)?)*$/i.test(manifest.scripts.dev.trim());
    if (!compatible) return false;
    // The runner restores dependencies from the chosen manager's lockfile before the agent can start.
    const manager = manifest.packageManager;
    if (typeof manager === 'string' && manager.startsWith('bun@')) {
      return Boolean((await readFile(path.join(directory, 'bun.lock'), 'utf8')).trim());
    }
    if (manager !== undefined && (typeof manager !== 'string' || !manager.startsWith('npm@'))) return false;
    const lock = JSON.parse(await readFile(path.join(directory, 'package-lock.json'), 'utf8'));
    return Number.isInteger(lock?.lockfileVersion) && lock.lockfileVersion > 0;
  } catch {
    return false;
  }
}

/** Parse and inspect files on the API server. Only the Builder runner executes project code. */
export async function prepareZipProject(zipPath: string, migrate = true) {
  const temporary = await mkdtemp(path.join(tmpdir(), 'bump-import-'));
  try {
    const unpacked = path.join(temporary, 'source');
    await mkdir(unpacked);
    await unpackZip(zipPath, unpacked).catch(error => {
      if (error instanceof ProjectArchiveError) throw error;
      throw new ProjectArchiveError('This ZIP could not be read. Try exporting the source again.');
    });
    const entries = await readdir(unpacked, { withFileTypes: true });
    const source = entries.length === 1 && entries[0].isDirectory() ? path.join(unpacked, entries[0].name) : unpacked;
    const needsMigration = migrate && !await isRunnableViteImport(source);
    let cwd = source;
    if (needsMigration) {
      const { getInitialTemplateObjectPath } = await import('./checkpoints/create.js');
      cwd = path.join(temporary, 'project');
      await mkdir(cwd);
      const template = storage.bucket(getBucketName()).file(getInitialTemplateObjectPath('react-vite'));
      await pipeline(template.createReadStream(), extract({ cwd, strict: true }));
    }
    const archivePath = path.join(temporary, 'project.tar.gz');
    if (needsMigration) {
      await cp(source, path.join(cwd, 'import-source'), { recursive: true, force: false, errorOnExist: true });
    }
    await create({ cwd, gzip: true, file: archivePath, portable: true }, ['.']);
    return {
      needsMigration,
      open: () => createReadStream(archivePath),
      dispose: () => rm(temporary, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}
