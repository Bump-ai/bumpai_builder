import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const fields = ['templateVersion', 'templateDigest', 'uncompressedDigest', 'sizeBytes', 'fileCount', 'objectPath'];
const safePath = value => typeof value === 'string' && value.length > 0 && !/[\\:\x00-\x1f]/.test(value) && !value.startsWith('/') && value.split('/').every(part => part && part !== '.' && part !== '..');

export async function readTemplateLock() {
  const lock = JSON.parse(await fs.readFile(path.join(root, 'scripts/config/template-lock.json'), 'utf8'));
  if (lock.schemaVersion !== 1 || !/^[a-f0-9]{40}$/.test(lock.commit) ||
      ![lock.directory, lock.archive, lock.provenance].every(safePath)) throw new Error('Invalid template repository lock');
  return lock;
}

export async function templateRepositoryDirectory() {
  const directory = process.env.BUMP_TEMPLATE_REPOSITORY_DIR;
  if (!directory) throw new Error('Set BUMP_TEMPLATE_REPOSITORY_DIR to your own starter checkout. See the deployment contact in README.md.');
  return path.resolve(directory);
}

export async function templateSourceDirectory() {
  return path.join(await templateRepositoryDirectory(), (await readTemplateLock()).directory);
}

/** Immutable compressed bytes remain the release identity on every platform. */
export async function verifyLocalTemplateArchive(archivePath, manifestPath, lock) {
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  if (lock && fields.some(field => manifest[field] !== lock[field])) throw new Error('Template artifact does not match the Web-App template lock');
  const payload = await fs.readFile(archivePath);
  if (manifest.schemaVersion !== 1 || !/^[A-Za-z0-9._-]{1,80}$/.test(manifest.templateVersion) ||
      !/^sha256:[a-f0-9]{64}$/.test(manifest.templateDigest) ||
      manifest.objectPath !== `templates/react-vite/${manifest.templateVersion}/${manifest.templateDigest.slice(7)}/project.tar.gz` ||
      payload.length !== manifest.sizeBytes || sha256(payload) !== manifest.templateDigest ||
      sha256(gunzipSync(payload)) !== manifest.uncompressedDigest) {
    throw new Error('Template archive does not match its verified release provenance');
  }
  return { manifest, payload };
}

const normalized = bytes => {
  if (bytes.includes(0)) return bytes;
  try { return Buffer.from(new TextDecoder('utf-8', { fatal: true }).decode(bytes).replaceAll('\r\n', '\n')); }
  catch { return bytes; }
};

export async function verifyTemplateSource(source, archivePath, fileCount) {
  const { listTemplateFiles } = await import('./template-files.mjs');
  const tar = await import('tar');
  const entries = new Map();
  const pending = [];
  let invalid = false;
  await tar.t({ file: archivePath, strict: true, onReadEntry(entry) {
    const name = entry.path.replace(/^\.\//, '');
    if (entry.type !== 'File' || !safePath(name) || entries.has(name) || entries.size >= 10000 || entry.size > 16 * 1024 * 1024) {
      invalid = true; entry.resume(); return;
    }
    entries.set(name, null);
    pending.push(new Promise((resolve, reject) => {
      const chunks = [];
      entry.on('data', bytes => chunks.push(bytes));
      entry.on('error', reject);
      entry.on('end', () => { entries.set(name, Buffer.concat(chunks)); resolve(); });
    }));
  } });
  await Promise.all(pending);
  const files = await listTemplateFiles(source);
  if (invalid || entries.size !== fileCount || files.length !== fileCount) throw new Error('Template source differs from the pinned archive file list');
  for (const file of files) {
    const expected = entries.get(file);
    if (!expected || !normalized(expected).equals(normalized(await fs.readFile(path.join(source, file))))) {
      throw new Error(`Template source differs from the pinned archive: ${file}`);
    }
  }
}

export async function readLocalTemplate({ sourceDirectory } = {}) {
  const lock = await readTemplateLock();
  const repository = await templateRepositoryDirectory();
  const { stdout } = await exec('git', ['rev-parse', 'HEAD'], { cwd: repository, timeout: 10000, windowsHide: true });
  if (stdout.trim() !== lock.commit) throw new Error(`Template checkout must be pinned to ${lock.commit}; check out that revision in ${repository}.`);
  const archive = path.join(repository, lock.archive);
  const provenance = path.join(repository, lock.provenance);
  const verified = await verifyLocalTemplateArchive(archive, provenance, lock);
  const source = path.resolve(sourceDirectory || path.join(repository, lock.directory));
  await verifyTemplateSource(source, archive, lock.fileCount);
  return { ...verified, sourceDirectory: source, repositoryDirectory: repository };
}

export async function prepareLocalTemplateContext() {
  const verified = await readLocalTemplate();
  const context = path.join(root, '.local/runner-template');
  await fs.mkdir(context, { recursive: true });
  await fs.writeFile(path.join(context, 'runner-template.tar.gz'), verified.payload);
  await fs.writeFile(path.join(context, 'provenance.json'), JSON.stringify(verified.manifest));
  return { context, templateVersion: verified.manifest.templateVersion, templateDigest: verified.manifest.templateDigest };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const main = async () => {
    const [archivePath, manifestPath] = process.argv.slice(2);
    if (archivePath === '--source-directory') return console.log(await templateSourceDirectory());
    if (archivePath && manifestPath) {
      const { manifest } = await verifyLocalTemplateArchive(archivePath, manifestPath);
      return console.log(JSON.stringify({ templateDigest: manifest.templateDigest, fileCount: manifest.fileCount }));
    }
    console.log(JSON.stringify(await prepareLocalTemplateContext()));
  };
  void main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
