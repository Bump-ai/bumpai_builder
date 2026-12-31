import { ZipArchive } from 'archiver';
import type { File } from '@google-cloud/storage';
import { Semaphore } from 'async-mutex';
import { createReadStream, createWriteStream } from 'fs';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import * as tar from 'tar';
import { includeProjectSource } from './projectArchive.js';

const MAX_COMPRESSED_SOURCE_BYTES = 128 * 1024 * 1024;
const MAX_EXPANDED_SOURCE_BYTES = 192 * 1024 * 1024;
const MAX_ZIP_BYTES = 192 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 20_000;
const exportSemaphore = new Semaphore(1);

export class ProjectExportError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ProjectExportError';
    this.status = status;
  }
}

function exportTempRoot(): string {
  const dataRoot = process.env.DATA_ROOT?.trim();
  return dataRoot
    ? path.join(path.dirname(dataRoot), 'exports')
    : path.join(os.tmpdir(), 'bumpai-exports');
}

function byteLimit(maxBytes: number): Transform {
  let total = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      total += chunk.length;
      if (total > maxBytes) {
        callback(new ProjectExportError('The project source archive is too large to export.', 413));
        return;
      }
      callback(null, chunk);
    },
  });
}

function validateArchiveEntry(
  entryPath: string,
  entry: { type?: string; size?: number },
  totals: { bytes: number; entries: number },
): boolean {
  const normalized = entryPath.replaceAll('\\', '/').replace(/^\.\/+/, '');
  if ((!normalized || normalized === '.') && entry.type === 'Directory') return false;
  const resolved = path.posix.normalize(normalized);
  if (
    !resolved ||
    resolved === '.' ||
    path.posix.isAbsolute(resolved) ||
    /^[a-zA-Z]:\//.test(resolved) ||
    resolved === '..' ||
    resolved.startsWith('../')
  ) {
    throw new ProjectExportError('The project source archive contains an unsafe path.', 422);
  }

  if (entry.type !== 'File' && entry.type !== 'OldFile' && entry.type !== 'Directory') {
    throw new ProjectExportError('The project source archive contains an unsupported entry.', 422);
  }

  if (!includeProjectSource(resolved.replace(/\/$/, ''))) return false;

  totals.entries += 1;
  if (totals.entries > MAX_ARCHIVE_ENTRIES) {
    throw new ProjectExportError('The project source archive contains too many files.', 413);
  }

  if (entry.type === 'File' || entry.type === 'OldFile') {
    const entrySize = Number(entry.size || 0);
    if (!Number.isSafeInteger(entrySize) || entrySize < 0) {
      throw new ProjectExportError('The project source archive contains an invalid file size.', 422);
    }
    totals.bytes += entrySize;
    if (totals.bytes > MAX_EXPANDED_SOURCE_BYTES) {
      throw new ProjectExportError('The expanded project source is too large to export.', 413);
    }
  }
  return true;
}

export async function convertProjectTarGzToZip(sourcePath: string, destinationPath: string): Promise<void> {
  const extractRoot = `${destinationPath}.source`;
  await fs.mkdir(extractRoot, { recursive: true });
  const totals = { bytes: 0, entries: 0 };

  await tar.x({
    cwd: extractRoot,
    file: sourcePath,
    gzip: true,
    strict: true,
    preservePaths: false,
    filter: (entryPath, entry) => validateArchiveEntry(entryPath, entry, totals),
  });

  // The source tarball is no longer needed. Removing it before ZIP creation
  // keeps the conversion safely within the pod's bounded temporary disk.
  await fs.rm(sourcePath, { force: true });

  const output = createWriteStream(destinationPath, { mode: 0o600 });
  const archive = new ZipArchive({ zlib: { level: 9 } });
  archive.on('warning', (error) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') archive.emit('error', error);
  });

  const writing = pipeline(archive, byteLimit(MAX_ZIP_BYTES), output);
  archive.directory(extractRoot, false);
  await Promise.all([archive.finalize(), writing]);

  const zip = await fs.stat(destinationPath);
  if (zip.size > MAX_ZIP_BYTES) {
    throw new ProjectExportError('The ZIP export is too large to download.', 413);
  }
}

async function downloadSourceArchive(file: File, destinationPath: string): Promise<void> {
  const [metadata] = await file.getMetadata().catch((error: NodeJS.ErrnoException) => {
    if (error.code === '404') throw new ProjectExportError('Project source is not available to export yet.', 409);
    throw error;
  });
  const sourceSize = Number(metadata.size || 0);
  if (!Number.isFinite(sourceSize) || sourceSize <= 0) {
    throw new ProjectExportError('Project source is not available to export yet.', 409);
  }
  if (sourceSize > MAX_COMPRESSED_SOURCE_BYTES) {
    throw new ProjectExportError('The project source archive is too large to export.', 413);
  }

  await pipeline(
    file.createReadStream({ validation: true }),
    byteLimit(MAX_COMPRESSED_SOURCE_BYTES),
    createWriteStream(destinationPath, { mode: 0o600 }),
  );
}

export interface PreparedProjectExport {
  filename: string;
  size: number;
  stream: ReturnType<typeof createReadStream>;
  cleanup: () => Promise<void>;
}

export async function prepareProjectZipExport(file: File, filename: string): Promise<PreparedProjectExport> {
  const [, release] = await exportSemaphore.acquire();
  let released = false;
  const releaseOnce = () => {
    if (!released) {
      released = true;
      release();
    }
  };

  try {
    await fs.mkdir(exportTempRoot(), { recursive: true });
    const tempDir = await fs.mkdtemp(path.join(exportTempRoot(), 'project-'));
    const sourcePath = path.join(tempDir, 'project.tar.gz');
    const zipPath = path.join(tempDir, filename);

    try {
      await downloadSourceArchive(file, sourcePath);
      await convertProjectTarGzToZip(sourcePath, zipPath);
      const { size } = await fs.stat(zipPath);
      return {
        filename,
        size,
        stream: createReadStream(zipPath),
        cleanup: async () => {
          try {
            await fs.rm(tempDir, { recursive: true, force: true });
          } finally {
            releaseOnce();
          }
        },
      };
    } catch (error) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  } catch (error) {
    releaseOnce();
    throw error;
  }
}

export function projectExportFilename(projectName: string | undefined, projectId: string): string {
  const slug = (projectName || '')
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 64);
  return `${slug || `bumpai-project-${projectId}`}.zip`;
}
