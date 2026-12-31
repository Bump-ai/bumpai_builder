import { createHash } from 'node:crypto';
import { lookup as resolveDns } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import sharp from 'sharp';
import { websiteReferencesOnly } from './website-import/context.js';

export const REMOTE_IMAGE_LIMITS = Object.freeze({
  maxBytes: 10 * 1024 * 1024,
  maxPixels: 16_000_000,
  maxDimension: 16_384,
  maxFrames: 60,
  maxRedirects: 3,
  timeoutMs: 15_000,
});

export interface ImportedPublicImage {
  buffer: Buffer;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | 'image/avif';
  extension: 'png' | 'jpg' | 'webp' | 'gif' | 'avif';
  sha256: string;
}

export class RemoteImageImportError extends Error {
  constructor(public readonly code: string, message: string, public readonly statusCode?: number) {
    super(message);
    this.name = 'RemoteImageImportError';
  }
}

export interface PublicImageResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Readable;
}

/** Inject I/O for tests; URL, IP and image policies remain mandatory. */
export interface PublicImageDownloaderDependencies {
  resolveHostname: (hostname: string) => Promise<LookupAddress[]>;
  request: (options: https.RequestOptions) => Promise<PublicImageResponse>;
}

const forbiddenV4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) forbiddenV4.addSubnet(address, prefix, 'ipv4');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const forbiddenV6 = new BlockList();
for (const [address, prefix] of [
  ['2001::', 23], // Special-purpose space, including Teredo and ORCHID.
  ['2001:db8::', 32], ['2002::', 16], // Documentation and 6to4 (embedded IPv4).
  ['3ffe::', 16], ['3fff::', 20],
] as const) forbiddenV6.addSubnet(address, prefix, 'ipv6');

function publicAddress(address: string, family: number): boolean {
  if (isIP(address) !== family) return false;
  if (family === 4) return !forbiddenV4.check(address, 'ipv4');
  // Global unicast only. This also excludes IPv4-mapped, NAT64, loopback,
  // unspecified, link-local, private and multicast IPv6 destinations.
  return family === 6 && globalV6.check(address, 'ipv6') && !forbiddenV6.check(address, 'ipv6');
}

function validateUrl(raw: string): URL {
  if (typeof raw !== 'string' || raw.length > 4096 || /[\u0000-\u0020\u007f\\]/.test(raw)) {
    throw new RemoteImageImportError('REMOTE_IMAGE_URL_NOT_ALLOWED', 'Use an absolute public image URL without whitespace or control characters.');
  }
  let url: URL;
  try { url = new URL(raw); }
  catch { throw new RemoteImageImportError('REMOTE_IMAGE_URL_NOT_ALLOWED', 'The image URL is invalid.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password || url.hash) {
    throw new RemoteImageImportError('REMOTE_IMAGE_URL_NOT_ALLOWED', 'Image imports require anonymous HTTP or HTTPS URLs on default ports, without credentials or fragments.');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(hostname);
  if (family ? !publicAddress(hostname, family) : !hostname.includes('.') || /(?:^|\.)(?:localhost|local|internal|lan|home)\.?$/i.test(hostname)) {
    throw new RemoteImageImportError('REMOTE_IMAGE_URL_NOT_ALLOWED', 'The image URL must point to the public internet.');
  }
  for (const [name, value] of url.searchParams) {
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (/token|signature|credential|password|secret|authorization|session|signed|xamz|xgoog|awsaccess|googleaccess/.test(key) ||
        /^(?:auth(?:key|code|entication)?|apikey|accesskey(?:id)?|key(?:pairid|name)?|sig|policy|code|jwt|hdnea|hdnts|hmac)$/.test(key) ||
        /(?:^|[^A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:$|[^A-Za-z0-9_-])/.test(value)) {
      throw new RemoteImageImportError('REMOTE_IMAGE_URL_NOT_ALLOWED', 'Signed or authenticated image URLs cannot be imported as public app assets. Use an anonymous public image URL.');
    }
  }
  return url;
}

function cancelled(): Error {
  const error = new Error('Image import was cancelled.');
  error.name = 'AbortError';
  return error;
}

function withAbort<T>(work: Promise<T>, signal: AbortSignal, stop?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => { stop?.(); reject(cancelled()); };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function nativeRequest(options: https.RequestOptions): Promise<PublicImageResponse> {
  return new Promise((resolve, reject) => {
    const request = (options.protocol === 'https:' ? https : http).request(options, response => {
      resolve({ statusCode: response.statusCode || 0, headers: response.headers, body: response });
    });
    request.once('error', reject);
    request.end();
  });
}

function closeBody(body: Readable) {
  // A rejected/redirected response is not consumed. Still handle a late socket
  // error while destroying it, so it cannot escape as an unhandled event.
  body.on('error', () => {});
  body.destroy();
}

async function responseBytes(response: PublicImageResponse, signal: AbortSignal, maxBytes: number): Promise<Buffer> {
  const declared = response.headers['content-length'];
  let length: number | null = null;
  if (declared !== undefined) {
    if (typeof declared !== 'string' || !/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared))) {
      throw new RemoteImageImportError('REMOTE_IMAGE_INVALID_RESPONSE', 'The image server returned an invalid content length.');
    }
    length = Number(declared);
    if (length > maxBytes) throw new RemoteImageImportError('REMOTE_IMAGE_TOO_LARGE', 'The remote image exceeds the 10 MB import limit.');
  }
  const encoding = response.headers['content-encoding'];
  if (encoding && encoding.toLowerCase() !== 'identity') {
    throw new RemoteImageImportError('REMOTE_IMAGE_INVALID_RESPONSE', 'The image server ignored the requested uncompressed transfer.');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  await withAbort((async () => {
    for await (const chunk of response.body) {
      if (signal.aborted) throw cancelled();
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += bytes.length;
      if (total > maxBytes) throw new RemoteImageImportError('REMOTE_IMAGE_TOO_LARGE', 'The remote image exceeds the 10 MB import limit.');
      chunks.push(bytes);
    }
  })(), signal, () => closeBody(response.body));
  if (!total || length !== null && length !== total) {
    throw new RemoteImageImportError('REMOTE_IMAGE_INVALID_RESPONSE', 'The image response was empty or incomplete.');
  }
  return Buffer.concat(chunks, total);
}

function rasterType(buffer: Buffer): Pick<ImportedPublicImage, 'mimeType' | 'extension'> {
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { mimeType: 'image/png', extension: 'png' };
  if (buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return { mimeType: 'image/jpeg', extension: 'jpg' };
  if (['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString('ascii'))) return { mimeType: 'image/gif', extension: 'gif' };
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return { mimeType: 'image/webp', extension: 'webp' };
  if (buffer.length >= 16 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const boxEnd = buffer.readUInt32BE(0);
    if (boxEnd >= 16 && boxEnd <= buffer.length && boxEnd <= 1024) {
      const avifBrand = (offset: number) => ['avif', 'avis'].includes(buffer.subarray(offset, offset + 4).toString('ascii'));
      if (avifBrand(8)) return { mimeType: 'image/avif', extension: 'avif' };
      for (let offset = 16; offset + 4 <= boxEnd; offset += 4) {
        if (avifBrand(offset)) return { mimeType: 'image/avif', extension: 'avif' };
      }
    }
  }
  throw new RemoteImageImportError('REMOTE_IMAGE_UNSUPPORTED_FORMAT', 'The URL did not return a supported raster image. Use PNG, JPEG, WebP, GIF or AVIF; remote SVG is not imported.');
}

async function validateRaster(buffer: Buffer, contentType: string | undefined, signal: AbortSignal, deadline: number): Promise<ImportedPublicImage> {
  const type = rasterType(buffer);
  const declared = contentType?.split(';')[0].trim().toLowerCase().replace('image/jpg', 'image/jpeg');
  if (declared && declared !== 'application/octet-stream' && declared !== type.mimeType) {
    throw new RemoteImageImportError('REMOTE_IMAGE_INVALID_RESPONSE', 'The image response content type does not match its raster bytes.');
  }
  const image = sharp(buffer, { animated: true, failOn: 'warning', limitInputPixels: REMOTE_IMAGE_LIMITS.maxPixels })
    .timeout({ seconds: Math.max(1, Math.ceil((deadline - Date.now()) / 1000)) });
  try {
    const metadata = await withAbort(image.metadata(), signal, () => image.destroy());
    const width = metadata.width || 0;
    const height = metadata.pageHeight || metadata.height || 0;
    const frames = metadata.pages || 1;
    if (!width || !height || width > REMOTE_IMAGE_LIMITS.maxDimension || height > REMOTE_IMAGE_LIMITS.maxDimension ||
        frames > REMOTE_IMAGE_LIMITS.maxFrames || width * height * frames > REMOTE_IMAGE_LIMITS.maxPixels) {
      throw new RemoteImageImportError('REMOTE_IMAGE_TOO_LARGE', 'The image dimensions or animation exceed the safe import limits.');
    }
    // Metadata alone accepts some truncated images. Statistics force a full
    // pixel decode (all selected frames), without retaining a raw pixel buffer.
    await withAbort(image.stats(), signal, () => image.destroy());
    return { buffer, ...type, sha256: createHash('sha256').update(buffer).digest('hex') };
  } catch (error) {
    if (signal.aborted) throw cancelled();
    if (error instanceof RemoteImageImportError) throw error;
    throw new RemoteImageImportError('REMOTE_IMAGE_INVALID_IMAGE', 'The remote image is corrupt, incomplete or exceeds the decoding limits.');
  } finally {
    image.destroy();
  }
}

function createPublicDownloader<T>(accept: string, maxBytes: number, decode: (bytes: Buffer, type: string | undefined, signal: AbortSignal, deadline: number, url: URL) => T | Promise<T>, overrides: Partial<PublicImageDownloaderDependencies> = {}, policy?: {
  validate: (url: URL) => void;
  beforeRequest: (url: URL, signal: AbortSignal) => Promise<void>;
  response: (response: PublicImageResponse, signal: AbortSignal, url: URL) => Promise<T>;
}) {
  const dependencies: PublicImageDownloaderDependencies = {
    resolveHostname: hostname => resolveDns(hostname, { all: true, verbatim: true }),
    request: nativeRequest,
    ...overrides,
  };
  return async function download(url: string, options: { signal?: AbortSignal } = {}): Promise<T> {
    if (websiteReferencesOnly()) throw new RemoteImageImportError('WEBSITE_REFERENCE_ONLY', 'This import build may use saved website assets only. Do not fetch additional images or pages.');
    let current = validateUrl(url);
    if (options.signal?.aborted) throw cancelled();
    const controller = new AbortController();
    let timedOut = false;
    const deadline = Date.now() + REMOTE_IMAGE_LIMITS.timeoutMs;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, REMOTE_IMAGE_LIMITS.timeoutMs);
    const abort = () => controller.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    const signal = controller.signal;
    const visited = new Set<string>();
    try {
      for (let redirects = 0; ; redirects += 1) {
        if (signal.aborted) throw cancelled();
        policy?.validate(current);
        if (policy) await policy.beforeRequest(current, signal);
        if (visited.has(current.href)) throw new RemoteImageImportError('REMOTE_IMAGE_REDIRECT_LIMIT', 'The image server returned a redirect loop.');
        visited.add(current.href);
        const hostname = current.hostname.replace(/^\[|\]$/g, '');
        const family = isIP(hostname);
        let addresses: LookupAddress[];
        try {
          addresses = family ? [{ address: hostname, family }] : await withAbort(dependencies.resolveHostname(hostname), signal);
        } catch {
          if (signal.aborted) throw cancelled();
          throw new RemoteImageImportError('REMOTE_IMAGE_DNS_FAILED', 'The image hostname could not be resolved.');
        }
        if (!addresses.length || addresses.some(address => !publicAddress(address.address, address.family))) {
          throw new RemoteImageImportError('REMOTE_IMAGE_URL_NOT_ALLOWED', 'The image hostname does not resolve exclusively to public internet addresses.');
        }
        // Prefer IPv4 for parity with the hosted runners' public IPv4 egress.
        const pinned = addresses.find(address => address.family === 4) || addresses[0];
        const lookup: LookupFunction = (requestedHost, lookupOptions, callback) => {
          if (requestedHost !== hostname) return callback(new Error('Unexpected image request hostname.'), []);
          if (lookupOptions.all) callback(null, [{ ...pinned }]);
          else callback(null, pinned.address, pinned.family);
        };
        const response = await withAbort(dependencies.request({
          protocol: current.protocol,
          hostname,
          port: current.protocol === 'https:' ? 443 : 80,
          path: `${current.pathname}${current.search}`,
          method: 'GET',
          headers: { Accept: accept, 'Accept-Encoding': 'identity', 'User-Agent': policy ? 'BumpAI-Importer/1.0' : 'Bump-Image-Importer/1.0' },
          agent: false,
          family: pinned.family,
          lookup,
          servername: family ? undefined : hostname,
          rejectUnauthorized: true,
          maxHeaderSize: 16 * 1024,
          signal,
        }), signal);
        try {
          if (policy) return await policy.response(response, signal, current);
          if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
            if (redirects >= REMOTE_IMAGE_LIMITS.maxRedirects) throw new RemoteImageImportError('REMOTE_IMAGE_REDIRECT_LIMIT', 'The image server returned too many redirects.');
            const location = response.headers.location;
            if (!location || /[\u0000-\u0020\u007f\\]/.test(location)) throw new RemoteImageImportError('REMOTE_IMAGE_INVALID_RESPONSE', 'The image server returned an invalid redirect.');
            let redirected: URL;
            try { redirected = new URL(location, current); }
            catch { throw new RemoteImageImportError('REMOTE_IMAGE_INVALID_RESPONSE', 'The image server returned an invalid redirect.'); }
            current = validateUrl(redirected.href);
            continue;
          }
          if (response.statusCode !== 200) throw new RemoteImageImportError('REMOTE_IMAGE_HTTP_ERROR', `The image server returned HTTP ${response.statusCode}.`, response.statusCode);
          const buffer = await responseBytes(response, signal, maxBytes);
          return await decode(buffer, response.headers['content-type'], signal, deadline, current);
        } finally {
          closeBody(response.body);
        }
      }
    } catch (error) {
      if (timedOut) throw new RemoteImageImportError('REMOTE_IMAGE_TIMEOUT', 'The image import exceeded its 15 second deadline.');
      if (signal.aborted) throw cancelled();
      if (error instanceof RemoteImageImportError) throw error;
      if (error instanceof Error && error.name === 'WebsiteImportError') throw error;
      // Never propagate socket/decoder messages containing credentials or URL
      // query values supplied by a remote server.
      throw new RemoteImageImportError('REMOTE_IMAGE_REQUEST_FAILED', 'The remote image could not be downloaded.');
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
    }
  };
}

export function createPublicImageDownloader(overrides: Partial<PublicImageDownloaderDependencies> = {}) {
  return createPublicDownloader('image/png,image/jpeg,image/webp,image/gif,image/avif', REMOTE_IMAGE_LIMITS.maxBytes, validateRaster, overrides);
}

export function createPublicHtmlDownloader(overrides: Partial<PublicImageDownloaderDependencies> = {}) {
  return createPublicDownloader('text/html,application/xhtml+xml', 2 * 1024 * 1024, (bytes, type, _signal, _deadline, url) => {
    if (!/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(type || '')) {
      throw new RemoteImageImportError('REMOTE_HTML_CONTENT_TYPE', 'The URL did not return an HTML page.');
    }
    return { html: bytes.toString('utf8'), url: url.href };
  }, overrides);
}

export const downloadPublicImage = createPublicImageDownloader();

/** One pinned request only. Website policy owns redirects, budgets and retries. */
export function createWebsiteResourceDownloader(policy: {
  validate: (url: URL) => void;
  beforeRequest: (url: URL, signal: AbortSignal) => Promise<void>;
}, overrides: Partial<PublicImageDownloaderDependencies> = {}) {
  return async (url: string, maxBytes: number, signal?: AbortSignal) => {
    return createPublicDownloader('*/*', maxBytes, () => { throw new Error('Unreachable'); }, overrides, {
      ...policy,
      async response(response, requestSignal, current) {
        const redirect = [301, 302, 303, 307, 308].includes(response.statusCode);
        // Empty errors and redirects are valid transport responses, not successful resources.
        const body = redirect || response.statusCode === 204 || response.headers['content-length'] === '0'
          ? Buffer.alloc(0) : await responseBytes(response, requestSignal, maxBytes);
        return { url: current.href, status: response.statusCode, headers: response.headers, body };
      },
    })(url, { signal });
  };
}

export async function validateWebsiteImage(buffer: Buffer, contentType: string | undefined, signal: AbortSignal) {
  return validateRaster(buffer, contentType, signal, Date.now() + 15_000);
}
