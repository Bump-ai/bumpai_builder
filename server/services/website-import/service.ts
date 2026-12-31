import { randomUUID, createHash } from 'node:crypto';
import Redis from 'ioredis';
import WebsiteImport, { type WebsiteImportRecord } from '../../models/WebsiteImport.mongoose.js';
import type { HydratedDocument } from 'mongoose';
import { WebsiteCrawler } from './crawler.js';
import { LIMITS, websiteUrl, WebsiteImportError } from './policy.js';
import type { WebsiteCandidate, WebsiteImportManifest } from '../../../src/lib/builder/website-import.js';
import { isLocalMode } from '../../local/config.js';
import { discoverySchema, validateManifest } from './contracts.js';

const LEASE_MS = 150_000; // Longer than the worker and API timeouts.
function activeLimit(environment: string) {
  if (environment !== 'prod') return 3;
  const limit = Number(process.env.WEBSITE_IMPORT_MAX_ACTIVE ?? 4);
  if (!Number.isInteger(limit) || limit < 1 || limit > 40) throw new WebsiteImportError('UNAVAILABLE', 'Website import capacity is not configured correctly.');
  return limit;
}

let coordination: Redis | undefined;
function redis() {
  if (!process.env.REDIS_URI) throw new WebsiteImportError('UNAVAILABLE', 'Website imports require request coordination. Try a ZIP import instead.');
  if (!coordination) {
    coordination = new Redis(process.env.REDIS_URI, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
    coordination.on('error', () => {});
  }
  return coordination;
}
async function lease(userId: string, origin: string) {
  const client = redis();
  if (client.status !== 'ready') await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new WebsiteImportError('UNAVAILABLE', 'Import coordination is unavailable.')); }, 3000);
    const ready = () => { cleanup(); resolve(); };
    const cleanup = () => { clearTimeout(timer); client.off('ready', ready); };
    client.once('ready', ready);
  });
  const environment = (process.env.BUMPAI_ENVIRONMENT || 'local').toLowerCase();
  const prefix = 'website-import:' + environment + ':';
  const keys = [prefix + 'user:' + createHash('sha256').update(userId).digest('hex'), prefix + 'site:' + createHash('sha256').update(origin).digest('hex'), prefix + 'active'];
  const token = randomUUID();
  // Check all three limits and reserve the slot atomically across API replicas.
  const granted = await client.eval(`if redis.call('EXISTS',KEYS[1]) == 1 or redis.call('EXISTS',KEYS[2]) == 1 then return 0 end
    local time = redis.call('TIME')
    local now = time[1] * 1000 + math.floor(time[2] / 1000)
    redis.call('ZREMRANGEBYSCORE',KEYS[3],'-inf',now)
    if redis.call('ZCARD',KEYS[3]) >= tonumber(ARGV[3]) then return -1 end
    redis.call('PSETEX',KEYS[1],ARGV[2],ARGV[1])
    redis.call('PSETEX',KEYS[2],ARGV[2],ARGV[1])
    redis.call('ZADD',KEYS[3],now + tonumber(ARGV[2]),ARGV[1])
    redis.call('PEXPIRE',KEYS[3],ARGV[2])
    return 1`, keys.length, ...keys, token, LEASE_MS, activeLimit(environment));
  if (granted === -1) throw new WebsiteImportError('BUSY', 'Website imports are at capacity. Try again shortly.');
  if (granted !== 1) throw new WebsiteImportError('BUSY', 'An import for this account or website is already running. Please wait.');
  return async () => {
    await client.eval(`for i=1,2 do if redis.call('GET',KEYS[i]) == ARGV[1] then redis.call('DEL',KEYS[i]) end end
      return redis.call('ZREM',KEYS[3],ARGV[1])`, keys.length, ...keys, token);
  };
}
export function selectedCandidates(candidates: WebsiteCandidate[], ids: unknown): WebsiteCandidate[] {
  if (!Array.isArray(ids) || !ids.length || ids.length > LIMITS.pages || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string')) throw new WebsiteImportError('SELECTION', 'Choose between one and five pages.');
  return ids.map(id => {
    const candidate = candidates.find(c => c.id === id && !c.blocked);
    if (!candidate) throw new WebsiteImportError('SELECTION', 'A selected page is not available in this import.');
    return candidate;
  });
}
async function crawl(operation: 'discover' | 'capture', url: string, candidates: WebsiteCandidate[], signal: AbortSignal) {
  const workerUrl = process.env.WEBSITE_IMPORT_WORKER_URL;
  if (!workerUrl) {
    if (!isLocalMode()) throw new WebsiteImportError('UNAVAILABLE', 'Website importing is not enabled yet. Upload a ZIP instead.');
    const crawler = new WebsiteCrawler(url, { signal, screenshots: true });
    return operation === 'discover' ? crawler.discover(url) : crawler.capture(candidates);
  }
  const token = process.env.WEBSITE_IMPORT_WORKER_TOKEN;
  if (!token) throw new WebsiteImportError('UNAVAILABLE', 'The website import worker is not configured.');
  const response = await fetch(new URL('/crawl', workerUrl), { method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(125_000)]),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ operation, url, candidates }) });
  const reader = response.body?.getReader();
  if (!reader) throw new WebsiteImportError('WORKER', 'The import worker returned no reference.');
  const chunks: Buffer[] = []; let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 16 * 1024 * 1024) throw new WebsiteImportError('BUDGET', 'The import worker response exceeded its limit.');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel(); }
  const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (response.status === 503 && result.code === 'BUSY') throw new WebsiteImportError('BUSY', 'Website imports are at capacity. Try again shortly.');
  if (!response.ok) throw new WebsiteImportError('WORKER', typeof result.error === 'string' ? result.error : 'Website import stopped.');
  return result;
}
export async function getImport(id: string, userId: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new WebsiteImportError('NOT_FOUND', 'Website import not found.');
  const job = await WebsiteImport.findOne({ _id: id, userId, expiresAt: { $gt: new Date() } });
  if (!job) throw new WebsiteImportError('NOT_FOUND', 'This website import is unavailable or has expired.');
  return job;
}
export function importSummary(job: { _id: string; origin: string; candidates: WebsiteCandidate[]; warnings: string[]; expiresAt: Date; status: string; error?: string }) {
  return { id: job._id, origin: job.origin, candidates: job.candidates, warnings: job.warnings, expiresAt: job.expiresAt.toISOString(), status: job.status, error: job.error };
}
export async function discoverWebsite(userId: string, raw: unknown, permission: unknown, signal: AbortSignal) {
  if (permission !== true) throw new WebsiteImportError('PERMISSION', 'Confirm that you own the website or have permission to recreate it.');
  const url = websiteUrl(typeof raw === 'string' ? raw : '');
  const release = await lease(userId, url.origin);
  let job: HydratedDocument<WebsiteImportRecord> | undefined;
  try {
    job = await WebsiteImport.create({ _id: randomUUID(), userId, origin: url.origin, startUrl: url.href, status: 'discovering', candidates: [], selectedIds: [], warnings: [], expiresAt: new Date(Date.now() + 30 * 60_000) });
    const result = discoverySchema.parse(await crawl('discover', url.href, [], signal));
    if (result.origin !== url.origin || new Set(result.candidates.map(c => c.id)).size !== result.candidates.length) throw new WebsiteImportError('MANIFEST', 'The discovered page list is invalid.');
    for (const candidate of result.candidates.filter(c => !c.blocked)) websiteUrl(candidate.url, url.origin);
    job.candidates = result.candidates; job.warnings = result.warnings; job.status = 'selecting'; await job.save();
    return importSummary(job);
  } catch (error) {
    if (job) { job.status = 'failed'; job.error = importErrorMessage(error); await job.save(); }
    throw error;
  } finally { await release(); }
}
export async function captureWebsite(id: string, userId: string, ids: unknown, signal: AbortSignal) {
  const job = await getImport(id, userId);
  const candidates = selectedCandidates(job.candidates, ids);
  if (job.status === 'ready' && JSON.stringify(job.selectedIds) === JSON.stringify(ids)) return { id, title: job.manifest?.pages[0]?.title || '', url: job.startUrl };
  if (job.status !== 'selecting') throw new WebsiteImportError('STATE', job.error || 'This import is no longer available for selection.');
  const release = await lease(userId, job.origin);
  try {
    const claimed = await WebsiteImport.updateOne({ _id: id, status: 'selecting' }, { $set: { status: 'capturing', selectedIds: ids } });
    if (!claimed.modifiedCount) throw new WebsiteImportError('STATE', 'This import is already running.');
    try {
      const manifest = validateManifest(await crawl('capture', job.startUrl, candidates, signal), job.origin, candidates.map(c => c.id));
      await WebsiteImport.updateOne({ _id: id }, { $set: { manifest, status: 'ready', warnings: manifest.warnings } });
      return { id, title: manifest.pages[0].title, url: job.startUrl };
    } catch (error) {
      const state = error instanceof WebsiteImportError && error.code === 'BUSY'
        ? { status: 'selecting', selectedIds: [] }
        : { status: 'failed', error: importErrorMessage(error) };
      await WebsiteImport.updateOne({ _id: id, status: 'capturing' }, { $set: state });
      throw error;
    }
  } finally { await release(); }
}
export function importErrorMessage(error: unknown) {
  if (error instanceof WebsiteImportError) return error.message;
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) return 'Import cancelled or timed out. No further requests will be sent.';
  return 'The public website could not be read safely. Import stopped. Upload a ZIP or screenshots instead.';
}
