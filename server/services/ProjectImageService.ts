import { createHash } from 'node:crypto';
import { Mutex } from 'async-mutex';
import { downloadPublicImage, type ImportedPublicImage } from './RemoteImageImportService.js';
import { findImageSources, rewriteImageSources, type ImageSourceFile, type ImageSourceReference } from '../validation/imageSources.js';

const MANIFEST_PATH = '.bumpai/imported-images.json';
const ASSET_PATH = /^public\/imported-assets\/([a-f0-9]{64})\.(png|jpg|webp|gif|avif)$/;
export const PROJECT_IMAGE_LIMITS = Object.freeze({ files: 500, fileBytes: 2 * 1024 * 1024, sourceBytes: 12 * 1024 * 1024, images: 100, importedBytes: 100 * 1024 * 1024, concurrency: 4, timeoutMs: 120_000 });

export interface ImageProjectFiles {
  listFiles(projectId: string, relativePath: string, recursive: boolean): Promise<string[]>;
  readFile(projectId: string, relativePath: string, encoding?: 'utf-8' | 'base64'): Promise<string>;
  writeFile(projectId: string, relativePath: string, content: string): Promise<void>;
  writeBase64File(projectId: string, relativePath: string, content: string): Promise<void>;
}
interface CachedImage { filePath: string; sha256: string; sourceUrl?: string }
interface Manifest { version: 1; images: Record<string, CachedImage> }
export interface ImagePreparationFailure { url: string; locations: { file: string; line: number }[]; message: string }
export interface ImagePreparationReport {
  success: boolean;
  checked: number;
  imported: number;
  reused: number;
  rewrittenFiles: string[];
  failures: ImagePreparationFailure[];
}
export interface ImportedProjectImage extends CachedImage { success: true; publicUrl: string; reused: boolean }

const projectLocks = new Map<string, { mutex: Mutex; users: number }>();
async function exclusive<T>(projectId: string, work: () => Promise<T>): Promise<T> {
  const entry = projectLocks.get(projectId) || { mutex: new Mutex(), users: 0 };
  projectLocks.set(projectId, entry);
  entry.users++;
  try { return await entry.mutex.runExclusive(work); }
  finally { if (--entry.users === 0) projectLocks.delete(projectId); }
}
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const normalizeUrl = (url: string) => url.startsWith('//') ? `https:${url}` : url;
function diagnosticUrl(raw: string): string {
  try {
    const url = new URL(normalizeUrl(raw));
    return `${url.protocol}//${url.host}${url.pathname}${url.search ? '?[query omitted]' : ''}`;
  } catch { return raw.startsWith('/imported-assets/') ? raw : '[invalid image URL]'; }
}
function checkAbort(signal?: AbortSignal): void { signal?.throwIfAborted(); }

/** The same service is used by explicit import tools and every canonical build. */
export class ProjectImageService {
  constructor(private readonly files: ImageProjectFiles, private readonly download: typeof downloadPublicImage = downloadPublicImage) {}

  private async manifest(projectId: string): Promise<Manifest> {
    try {
      const source = await this.files.readFile(projectId, MANIFEST_PATH);
      if (Buffer.byteLength(source) > 512 * 1024) return { version: 1, images: {} };
      const parsed = JSON.parse(source);
      if (parsed.version === 1 && parsed.images && typeof parsed.images === 'object' && !Array.isArray(parsed.images)) {
        const images: Record<string, CachedImage> = {};
        for (const [key, entry] of Object.entries(parsed.images)) {
          const image = entry as CachedImage;
          if (/^[a-f0-9]{64}$/.test(key) && typeof image?.filePath === 'string' && ASSET_PATH.exec(image.filePath)?.[1] === image.sha256) {
            images[key] = { filePath: image.filePath, sha256: image.sha256,
              ...(typeof image.sourceUrl === 'string' && digest(image.sourceUrl) === key ? { sourceUrl: image.sourceUrl } : {}),
            };
          }
        }
        return { version: 1, images };
      }
    } catch { /* Missing/old optional cache: fetch and verify again. */ }
    return { version: 1, images: {} };
  }

  private async validLocal(projectId: string, filePath: string): Promise<boolean> {
    const match = ASSET_PATH.exec(filePath);
    if (!match) return false;
    try {
      const encoded = await this.files.readFile(projectId, filePath, 'base64');
      if (encoded.length > 14 * 1024 * 1024) return false;
      return digest(Buffer.from(encoded, 'base64')) === match[1];
    } catch { return false; }
  }

  private async materialize(projectId: string, url: string, manifest: Manifest, options: { signal?: AbortSignal; accountBytes?: (bytes: number) => void; expectedSha256?: string }): Promise<ImportedProjectImage> {
    checkAbort(options.signal);
    const normalized = normalizeUrl(url);
    const key = digest(normalized);
    const cached = manifest.images[key];
    if (cached && await this.validLocal(projectId, cached.filePath)) {
      return { success: true, ...cached, publicUrl: `/${cached.filePath.slice(7)}`, reused: true };
    }
    const image: ImportedPublicImage = await this.download(normalized, { signal: options.signal });
    checkAbort(options.signal);
    if (options.expectedSha256 && image.sha256 !== options.expectedSha256) throw new Error('The original image source changed. Automatic recovery cannot replace the verified original with different content. Confirm the correct asset and import it explicitly.');
    options.accountBytes?.(image.buffer.length);
    const filePath = `public/imported-assets/${image.sha256}.${image.extension}`;
    await this.files.writeBase64File(projectId, filePath, image.buffer.toString('base64'));
    // Retain the verified anonymous original privately so missing assets can
    // be recovered without guessing. Signed/authenticated URLs are rejected by
    // the downloader; .bumpai metadata is not part of the public Vite build.
    const entry = { filePath, sha256: image.sha256, sourceUrl: normalized };
    manifest.images[key] = entry;
    return { success: true, ...entry, publicUrl: `/${filePath.slice(7)}`, reused: false };
  }

  async importImage(projectId: string, url: string, options: { signal?: AbortSignal } = {}): Promise<ImportedProjectImage> {
    return exclusive(projectId, async () => {
      checkAbort(options.signal);
      const manifest = await this.manifest(projectId);
      const image = await this.materialize(projectId, url, manifest, options);
      await this.files.writeFile(projectId, MANIFEST_PATH, JSON.stringify(manifest, null, 2));
      return image;
    });
  }

  async prepare(projectId: string, options: { signal?: AbortSignal; generatedImageUrls?: readonly string[] } = {}): Promise<ImagePreparationReport> {
    return exclusive(projectId, async () => {
      checkAbort(options.signal);
      const signal = AbortSignal.any([AbortSignal.timeout(PROJECT_IMAGE_LIMITS.timeoutMs), ...(options.signal ? [options.signal] : [])]);
      const listed = await this.files.listFiles(projectId, '.', true);
      const paths = [...new Set(listed.map(file => file.replaceAll('\\', '/').replace(/^\/app\//, '').replace(/^\.\//, '')))]
        .filter(file => !file.split('/').some(part => ['..', 'node_modules', '.git', '.bumpai', 'dist', 'build', '.next', 'coverage', '__tests__', '__fixtures__'].includes(part)))
        .filter(file => !file.startsWith('/') && !/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(file) && /(?:\.(?:[cm]?[jt]sx?|css|html?)$|^(?:src|public|data)\/.*\.json$)/i.test(file));
      if (paths.length > PROJECT_IMAGE_LIMITS.files) throw new Error(`Image preparation supports at most ${PROJECT_IMAGE_LIMITS.files} source files. Split large static catalogues into runtime data.`);
      let sourceBytes = 0;
      const sources: ImageSourceFile[] = [];
      for (let index = 0; index < paths.length; index += PROJECT_IMAGE_LIMITS.concurrency) {
        checkAbort(signal);
        const batch = await Promise.all(paths.slice(index, index + PROJECT_IMAGE_LIMITS.concurrency).map(async path => {
          const content = await this.files.readFile(projectId, path);
          const bytes = Buffer.byteLength(content);
          sourceBytes += bytes;
          if (bytes > PROJECT_IMAGE_LIMITS.fileBytes || sourceBytes > PROJECT_IMAGE_LIMITS.sourceBytes) throw new Error('Static image source data exceeds the build inspection limit. Move large catalogues into runtime data.');
          return { path, content };
        }));
        sources.push(...batch);
      }
      const references = new Map<string, ImageSourceReference[]>();
      const byUrl = new Map<string, { file: string; line: number }[]>();
      const missingGenerated = new Set(options.generatedImageUrls);
      for (const file of sources) {
        const found = findImageSources(file);
        references.set(file.path, found);
        for (const ref of found) for (const url of ref.urls) {
          if (url.startsWith('/generated-assets/')) {
            missingGenerated.delete(url.split(/[?#]/, 1)[0]);
            continue;
          }
          const locations = byUrl.get(url) || [];
          if (!locations.some(location => location.file === ref.file && location.line === ref.line)) locations.push({ file: ref.file, line: ref.line });
          byUrl.set(url, locations);
        }
      }
      if (missingGenerated.size) {
        throw new Error(`App source is missing references to these generated images:\n${[...missingGenerated].join('\n')}\nUse these existing paths in their intended app slots, then build again. The images are already generated.`);
      }
      if (byUrl.size > PROJECT_IMAGE_LIMITS.images) throw new Error(`Found ${byUrl.size} static image URLs. A build supports at most ${PROJECT_IMAGE_LIMITS.images}; use a paginated backend for larger catalogues.`);
      const report: ImagePreparationReport = { success: true, checked: byUrl.size, imported: 0, reused: 0, rewrittenFiles: [], failures: [] };
      if (!byUrl.size) return report;
      const manifest = await this.manifest(projectId);
      const replacements = new Map<string, string>();
      const entries = [...byUrl];
      let importedBytes = 0;
      for (let index = 0; index < entries.length; index += PROJECT_IMAGE_LIMITS.concurrency) {
        checkAbort(options.signal);
        await Promise.all(entries.slice(index, index + PROJECT_IMAGE_LIMITS.concurrency).map(async ([url, locations]) => {
          try {
            checkAbort(signal);
            if (url.startsWith('/imported-assets/')) {
              if (await this.validLocal(projectId, `public${url}`)) report.reused++;
              else {
                const original = Object.values(manifest.images).find(entry => entry.filePath === `public${url}` && entry.sourceUrl);
                if (!original?.sourceUrl) throw new Error('The bundled image is missing or its content changed, and its original source is unknown. Import the exact original again and use its returned publicUrl.');
                const imported = await this.materialize(projectId, original.sourceUrl, manifest, { signal, expectedSha256: original.sha256, accountBytes: bytes => {
                  importedBytes += bytes;
                  if (importedBytes > PROJECT_IMAGE_LIMITS.importedBytes) throw new Error('Static image imports exceed the 100 MB build limit. Use smaller originals or runtime data.');
                } });
                replacements.set(url, imported.publicUrl);
                report.imported++;
              }
            } else {
              const imported = await this.materialize(projectId, url, manifest, { signal, accountBytes: bytes => {
                importedBytes += bytes;
                if (importedBytes > PROJECT_IMAGE_LIMITS.importedBytes) throw new Error('Static image imports exceed the 100 MB build limit. Use smaller originals or runtime data.');
              } });
              replacements.set(url, imported.publicUrl);
              if (imported.reused) report.reused++; else report.imported++;
            }
          } catch (error) {
            checkAbort(options.signal);
            report.failures.push({ url: diagnosticUrl(url), locations, message: signal.aborted ? 'Image preparation exceeded its two minute deadline.' : error instanceof Error ? error.message : 'Image verification failed.' });
          }
        }));
      }
      // Persist successful imports even when other images need repair. Repeated
      // checks then reuse immutable files instead of relying on the CDN again.
      await this.files.writeFile(projectId, MANIFEST_PATH, JSON.stringify(manifest, null, 2));
      for (const file of sources) {
        checkAbort(options.signal);
        const rewritten = rewriteImageSources(file, references.get(file.path)!, replacements);
        if (rewritten === file.content) continue;
        if (await this.files.readFile(projectId, file.path) !== file.content) throw new Error(`Source changed during image preparation: ${file.path}. Finish pending edits before building again.`);
        await this.files.writeFile(projectId, file.path, rewritten);
        report.rewrittenFiles.push(file.path);
      }
      report.success = report.failures.length === 0;
      return report;
    });
  }
}

export function imagePreparationFailureMessage(report: ImagePreparationReport): string {
  return 'Image verification failed before compilation:\n' + report.failures.map(failure =>
    `- ${failure.url} — ${failure.message}\n  Referenced at ${failure.locations.map(location => `${location.file}:${location.line}`).join(', ')}`,
  ).join('\n') + '\n\nFix every listed source. Use import_remote_image with a verified exact original and its returned publicUrl; preserve the identity and variant of catalog/product/card/person images. Never guess URL paths, hide failed resources, or replace exact originals with invented artwork. Then build again.';
}
