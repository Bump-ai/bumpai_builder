import { structuredPatch, type StructuredPatchHunk } from 'diff';

export const RUN_DIFF_PREFETCH_LINES = 20;
export const RUN_DIFF_DETAILS_LINES = 1000;
const PAGE_LINES = 2000;
const PAGE_BYTES = 256 * 1024;
const CONTEXT = 3;

type PatchMode = 'exact' | 'grouped';
type Patch = {
  hunks: StructuredPatchHunk[];
  added: number;
  removed: number;
  mode: PatchMode;
};

// Cache by the two immutable checkpoint generations, not by the latest draft.
const cache = new Map<string, { patch: Patch; expires: number; bytes: number }>();
const CACHE_BYTES = 16 * 1024 * 1024;
let cachedBytes = 0;

function evict(key: string) {
  cachedBytes -= cache.get(key)?.bytes ?? 0;
  cache.delete(key);
}

function readCachedPatch(key: string) {
  const cached = cache.get(key);
  if (!cached || cached.expires <= Date.now()) {
    evict(key);
    return;
  }
  cache.delete(key);
  cache.set(key, cached);
  return cached.patch;
}

export function getRunTextPatch(
  key: string, before: string | undefined, after: string | undefined,
  options: { maxEdits?: number; timeout: number; mode?: PatchMode },
): Patch | undefined {
  const cacheKey = JSON.stringify([key, options.mode ?? 'exact']);
  const cached = readCachedPatch(cacheKey);
  if (cached) return cached;
  if (!options.mode && options.maxEdits === undefined) {
    const grouped = readCachedPatch(JSON.stringify([key, 'grouped']));
    if (grouped) return grouped;
  }
  const left = before ?? '';
  const right = after ?? '';
  const hunks = options.mode === 'grouped'
    ? groupRewrite(left, right)
    : structuredPatch('', '', left, right, undefined, undefined, {
      context: CONTEXT, timeout: options.timeout, maxEditLength: options.maxEdits,
    })?.hunks;
  if (!hunks) return;
  const patch: Patch = { hunks, added: 0, removed: 0, mode: options.mode ?? 'exact' };
  let bytes = 256;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line[0] === '+') patch.added++;
      if (line[0] === '-') patch.removed++;
      bytes += line.length * 2 + 48;
    }
  }
  if (bytes <= CACHE_BYTES) {
    while (cache.size >= 128 || cachedBytes + bytes > CACHE_BYTES) {
      evict(cache.keys().next().value!);
    }
    cache.set(cacheKey, { patch, bytes, expires: Date.now() + 5 * 60_000 });
    cachedBytes += bytes;
  }
  return patch;
}

// If an explicitly opened rewrite exceeds the exact diff's CPU budget, keep
// its unchanged edges and present the changed middle as one replacement.
function groupRewrite(before: string, after: string): StructuredPatchHunk[] {
  const left = before.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const right = after.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let prefix = 0;
  while (prefix < left.length && left[prefix] === right[prefix]) prefix++;
  if (prefix === left.length && prefix === right.length) return [];
  let suffix = 0;
  while (suffix < Math.min(left.length, right.length) - prefix &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) suffix++;
  const start = Math.max(0, prefix - CONTEXT);
  const trailing = Math.min(suffix, CONTEXT);
  const lines: string[] = [];
  const append = (mark: string, source: string[], from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const line = source[i];
      if (line.endsWith('\n')) lines.push(mark + line.slice(0, -1));
      else lines.push(mark + line, '\\ No newline at end of file');
    }
  };
  append(' ', left, start, prefix);
  append('-', left, prefix, left.length - suffix);
  append('+', right, prefix, right.length - suffix);
  append(' ', right, right.length - suffix, right.length - suffix + trailing);
  return [{
    oldStart: start + 1, newStart: start + 1, lines,
    oldLines: left.length - suffix + trailing - start,
    newLines: right.length - suffix + trailing - start,
  }];
}

export function readRunDiffCursor(value: unknown) {
  if (typeof value !== 'string') return;
  const match = /^(exact|grouped)\.(\d{1,8})$/.exec(value);
  if (match) return { mode: match[1] as PatchMode, offset: Number(match[2]) };
}

export function pageRunTextPatch(patch: Patch, offset = 0) {
  const hunks: StructuredPatchHunk[] = [];
  let remaining = offset;
  let rows = 0;
  let changed = 0;
  let bytes = 512;
  let nextCursor: string | undefined;

  page: for (const hunk of patch.hunks) {
    if (remaining >= hunk.lines.length) {
      remaining -= hunk.lines.length;
      continue;
    }
    let oldStart = hunk.oldStart;
    let newStart = hunk.newStart;
    for (let i = 0; i < remaining; i++) {
      if (' -'.includes(hunk.lines[i][0])) oldStart++;
      if (' +'.includes(hunk.lines[i][0])) newStart++;
    }
    const pageHunk = { oldStart, newStart, oldLines: 0, newLines: 0, lines: [] as string[] };
    for (let i = remaining; i < hunk.lines.length; i++) {
      const raw = hunk.lines[i];
      const mark = raw[0];
      const isChange = mark === '+' || mark === '-';
      // Keep even a single minified line within the page byte budget.
      const line = raw.length > 12_000 ? raw.slice(0, 12_000) + '… [line shortened]' : raw;
      const lineBytes = Buffer.byteLength(JSON.stringify(line)) + 1;
      if (mark !== '\\' && ((isChange && changed === PAGE_LINES) || rows >= 3000 || bytes + lineBytes > PAGE_BYTES)) {
        nextCursor = `${patch.mode}.${offset + rows}`;
        break page;
      }
      if (!pageHunk.lines.length) hunks.push(pageHunk);
      pageHunk.lines.push(line);
      if (' -'.includes(mark)) pageHunk.oldLines++;
      if (' +'.includes(mark)) pageHunk.newLines++;
      if (isChange) changed++;
      rows++;
      bytes += lineBytes;
    }
    bytes += 128;
    remaining = 0;
  }
  return { hunks, added: patch.added, removed: patch.removed, changed, nextCursor, grouped: patch.mode === 'grouped' };
}
