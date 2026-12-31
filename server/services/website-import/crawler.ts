import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { load } from 'cheerio';
import postcss from 'postcss';
import { createWebsiteResourceDownloader, RemoteImageImportError, validateWebsiteImage, type PublicImageDownloaderDependencies } from '../RemoteImageImportService.js';
import { summarizeWebsite } from '../websiteReference.js';
import { challengeDetected, LIMITS, parseRobots, robotsAllows, websiteUrl, WebsiteImportError } from './policy.js';
import type { WebsiteCandidate, WebsitePage, WebsiteImportManifest, WebsiteAsset } from '../../../src/lib/builder/website-import.js';

type ResourceKind = 'robots' | 'sitemap' | 'html' | 'style' | 'image';
export interface CrawlOptions { signal?: AbortSignal; io?: Partial<PublicImageDownloaderDependencies>; reserve?: (origin: string, signal: AbortSignal) => Promise<void>; paceMs?: number; screenshots?: boolean }
export class WebsiteCrawler {
  readonly origin: string;
  readonly signal: AbortSignal;
  private requests = 0;
  private bytes = 0;
  private nextRequest = 0;
  private robots = parseRobots('');
  private robotsLoaded = false;
  constructor(url: string, private options: CrawlOptions = {}) {
    this.origin = websiteUrl(url).origin;
    this.signal = AbortSignal.any([AbortSignal.timeout(LIMITS.deadlineMs), ...(options.signal ? [options.signal] : [])]);
  }
  async fetch(raw: string, kind: ResourceKind): Promise<{ url: string; body: Buffer; type: string; missing?: boolean }> {
    const max = kind === 'robots' || kind === 'style' ? 512 * 1024 : kind === 'sitemap' ? 1024 * 1024 : 2 * 1024 * 1024;
    const download = createWebsiteResourceDownloader({
      validate: url => {
        websiteUrl(url.href, this.origin);
        if (kind !== 'robots' && (!this.robotsLoaded || !robotsAllows(this.robots.rules, url.pathname))) throw new WebsiteImportError('ROBOTS', 'The website does not permit importing this path.');
      },
      beforeRequest: async (_url, signal) => {
        this.signal.throwIfAborted();
        if (++this.requests > LIMITS.requests) throw new WebsiteImportError('BUDGET', 'The import reached its request limit.');
        const wait = Math.max(0, this.nextRequest - Date.now());
        if (wait) await delay(wait, undefined, { signal });
        if (this.options.reserve) await this.options.reserve(this.origin, signal);
        this.nextRequest = Date.now() + (this.options.paceMs ?? 1000);
      },
    }, this.options.io);
    let url = websiteUrl(raw, this.origin).href, redirects = 0, retried = false;
    const visited = new Set([url]);
    for (;;) {
      this.signal.throwIfAborted();
      let response: Awaited<ReturnType<typeof download>>;
      try { response = await download(url, Math.min(max, LIMITS.bytes - this.bytes), this.signal); }
      catch (error) {
        const transient = error instanceof RemoteImageImportError && ['REMOTE_IMAGE_REQUEST_FAILED', 'REMOTE_IMAGE_TIMEOUT', 'REMOTE_IMAGE_DNS_FAILED'].includes(error.code);
        if (!retried && transient && !this.signal.aborted) { retried = true; await delay(1000, undefined, { signal: this.signal }); continue; }
        throw error;
      }
      this.bytes += response.body.length;
      if (this.bytes > LIMITS.bytes) throw new WebsiteImportError('BUDGET', 'The import reached its download limit.');
      const type = String(response.headers['content-type'] || '').split(';')[0].toLowerCase();
      const text = response.body.toString('utf8');
      if (challengeDetected(text, response.headers)) throw new WebsiteImportError('CHALLENGE', 'The website presented a CAPTCHA or browser security challenge. Import stopped. Upload a ZIP or screenshots instead.');
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (++redirects > 2 || !response.headers.location) throw new WebsiteImportError('REDIRECT', 'The website returned too many or invalid redirects.');
        const destination = new URL(response.headers.location, url);
        if (destination.protocol === 'http:') throw new WebsiteImportError('REDIRECT', 'The website redirects from HTTPS to insecure HTTP. Import stopped without following that redirect. Enter a canonical HTTPS address directly or upload the website source instead.');
        const next = websiteUrl(destination.href, this.origin).href;
        if (visited.has(next)) throw new WebsiteImportError('REDIRECT', 'The website returned a redirect loop.');
        visited.add(next); url = next; continue;
      }
      // RFC 9309: a missing robots file means no published rules. Never retry or guess another robots path.
      if (kind === 'robots' && [404, 410].includes(response.status)) return { url, body: Buffer.alloc(0), type, missing: true };
      if ([500, 502, 503, 504].includes(response.status) && !retried && !response.headers['cf-ray']) {
        retried = true; await delay(1000, undefined, { signal: this.signal }); continue;
      }
      if (response.status !== 200) throw new WebsiteImportError('HTTP', `The website returned HTTP ${response.status}. Import stopped; no further paths will be tried.`);
      const accepted = kind === 'html' ? /^(text\/html|application\/xhtml\+xml)$/ : kind === 'sitemap' ? /^(application|text)\/(?:[\w.+-]*\+)?xml$/ : kind === 'style' ? /^text\/css$/ : kind === 'robots' ? /^text\/plain$/ : /^image\/(png|jpeg|webp|gif|avif)$/;
      if (!accepted.test(type)) throw new WebsiteImportError('CONTENT', `The website returned an unsupported ${kind} response. Import stopped.`);
      return { url, body: response.body, type };
    }
  }
  async loadRobots() {
    const response = await this.fetch(this.origin + '/robots.txt', 'robots');
    this.robots = parseRobots(response.body.toString('utf8'));
    this.robotsLoaded = true;
    return this.robots;
  }
  async discover(url: string) {
    const robots = await this.loadRobots();
    const start = await this.fetch(url, 'html');
    const html = start.body.toString('utf8');
    assertUsefulPage(html);
    const candidates: WebsiteCandidate[] = [], warnings: string[] = [];
    const seen = new Set<string>();
    const add = (raw: string, label: string, source: WebsiteCandidate['source']) => {
      if (candidates.length >= LIMITS.candidates) return;
      let parsed: URL;
      try { parsed = new URL(raw, start.url); } catch { return; }
      parsed.hash = '';
      if (parsed.origin !== this.origin || seen.has(parsed.href) || /\.(?:png|jpe?g|webp|svg|gif|pdf|zip|xml|css|js|woff2?)$/i.test(parsed.pathname)) return;
      seen.add(parsed.href);
      let blocked: string | undefined;
      try { websiteUrl(parsed.href, this.origin); if (!robotsAllows(robots.rules, parsed.pathname)) blocked = 'Excluded by robots.txt'; }
      catch (error) { blocked = error instanceof Error ? error.message : 'Unavailable'; }
      // Query/credential URLs may contain secrets. Never return those as candidates.
      if (parsed.search || parsed.username || parsed.password) return;
      candidates.push({ id: randomUUID(), url: parsed.href, route: parsed.pathname, label: label.trim().slice(0, 100) || parsed.pathname, source, ...(blocked ? { blocked } : {}) });
    };
    add(start.url, load(html)('title').text(), 'starting page');
    const $ = load(html);
    $('nav a[href], header a[href], footer a[href], main a[href], body a[href]').each((_i, node) => add($(node).attr('href')!, $(node).text(), 'navigation'));
    const queue = robots.sitemaps.map(url => ({ url, depth: 0 })), read = new Set<string>();
    while (queue.length && read.size < LIMITS.sitemaps && candidates.length < LIMITS.candidates) {
      const entry = queue.shift()!;
      let target: URL;
      try { target = websiteUrl(entry.url, this.origin); } catch { warnings.push('An out-of-scope sitemap was skipped.'); continue; }
      if (read.has(target.href)) continue;
      read.add(target.href);
      const xml = (await this.fetch(target.href, 'sitemap')).body.toString('utf8');
      if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new WebsiteImportError('XML', 'The sitemap contains unsupported declarations.');
      const doc = load(xml, { xmlMode: true });
      if (doc('sitemapindex').length && entry.depth < 1) doc('sitemap > loc').slice(0, LIMITS.sitemaps).each((_i, node) => { queue.push({ url: doc(node).text().trim(), depth: entry.depth + 1 }); });
      else doc('urlset > url > loc').slice(0, LIMITS.candidates).each((_i, node) => add(doc(node).text().trim(), '', 'sitemap'));
    }
    return { origin: this.origin, candidates, warnings };
  }
  async capture(candidates: WebsiteCandidate[]): Promise<WebsiteImportManifest> {
    if (!candidates.length || candidates.length > LIMITS.pages || candidates.some(c => c.blocked)) throw new WebsiteImportError('SELECTION', 'Choose between one and five available pages.');
    await this.loadRobots();
    const manifest: WebsiteImportManifest = { version: 1, origin: this.origin, pages: [], assets: [], warnings: [], capturedAt: new Date().toISOString() };
    const assets = new Map<string, WebsiteAsset>(), styles = new Map<string, string[]>();
    const documents: { url: string; html: string }[] = [];
    const resources = new Map<string, { body: Buffer; type: string }>();
    for (const candidate of candidates) {
      const response = await this.fetch(candidate.url, 'html');
      const html = response.body.toString('utf8');
      if (this.options.screenshots) documents.push({ url: response.url, html });
      assertUsefulPage(html);
      const $ = load(html);
      const summary = summarizeWebsite(html, response.url);
      const page: WebsitePage = { id: candidate.id, url: response.url, route: new URL(response.url).pathname, title: summary.title, description: $('meta[name="description"]').attr('content')?.slice(0, 500) || '', reference: summary.reference, metadata: {}, links: [], assetIds: [], styles: [], sha256: createHash('sha256').update(response.body).digest('hex') };
      $('meta[property^="og:"],meta[name^="twitter:"]').slice(0, 20).each((_i, node) => { page.metadata[$(node).attr('property') || $(node).attr('name')!] = ($(node).attr('content') || '').slice(0, 500); });
      const canonical = $('link[rel="canonical"]').attr('href');
      if (canonical) { try { page.metadata.canonical = websiteUrl(new URL(canonical, response.url).href, this.origin).href.slice(0, 500); } catch { manifest.warnings.push('An out-of-scope canonical URL was excluded.'); } }
      page.structuredData = [];
      $('script[type="application/ld+json"]').slice(0, 5).each((_i, node) => {
        const value = $(node).text();
        if (value.length > 4000) return;
        try { const parsed = JSON.parse(value); if (parsed && typeof parsed === 'object') page.structuredData!.push(JSON.stringify(parsed)); } catch { manifest.warnings.push('Invalid structured metadata was skipped.'); }
      });
      $('a[href]').slice(0, 100).each((_i, node) => { try { const url = websiteUrl(new URL($(node).attr('href')!, response.url).href, this.origin); page.links.push({ label: $(node).text().trim().slice(0, 100), route: url.pathname }); } catch { /* Excluded link */ } });
      const styleRefs = $('link[rel="stylesheet"][href]').slice(0, 3).map((_i, node) => $(node).attr('href')!).get();
      const inline = $('style').slice(0, 5).map((_i, node) => $(node).text()).get();
      for (const ref of styleRefs) {
        let url: string;
        try { url = websiteUrl(new URL(ref, response.url).href, this.origin).href; } catch { manifest.warnings.push('An external or parameterized stylesheet was skipped.'); continue; }
        if (!styles.has(url)) {
          const stylesheet = await this.fetch(url, 'style');
          styles.set(url, extractStyles(stylesheet.body.toString('utf8')));
          if (this.options.screenshots) resources.set(url, stylesheet);
        }
        page.styles.push(...styles.get(url)!);
      }
      for (const css of inline) page.styles.push(...extractStyles(css));
      page.styles = page.styles.slice(0, 150);
      const images = $('img[src]').slice(0, 30).map((_i, node) => $(node).attr('src')!).get();
      for (const ref of images) {
        let url: string;
        try { url = websiteUrl(new URL(ref, response.url).href, this.origin).href; } catch { manifest.warnings.push('An external or parameterized image was skipped.'); continue; }
        if (/\.svg$/i.test(new URL(url).pathname)) { manifest.warnings.push('An SVG image was skipped; provide a raster export if needed.'); continue; }
        if (!assets.has(url)) {
          if (assets.size >= LIMITS.assets) { manifest.warnings.push('The image limit was reached.'); break; }
          const image = await this.fetch(url, 'image');
          const checked = await validateWebsiteImage(image.body, image.type, this.signal);
          if (this.options.screenshots) resources.set(url, image);
          assets.set(url, { id: checked.sha256, sourceUrl: url, localPath: `public/imported-assets/${checked.sha256}.${checked.extension}`, mimeType: checked.mimeType, base64: image.body.toString('base64') });
        }
        page.assetIds.push(assets.get(url)!.id);
      }
      manifest.pages.push(page);
    }
    manifest.assets = [...assets.values()];
    if (this.options.screenshots) {
      const remaining = 15 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(manifest)) - 8192;
      let available = Math.min(2_000_000, remaining);
      try {
        const { renderSourceScreenshots } = await import('./source-screenshots.js');
        const shots = await renderSourceScreenshots(documents, resources, this.signal);
        for (const page of manifest.pages) {
          page.screenshots = (shots.get(page.url) || []).filter(shot => {
            if (shot.jpeg.length > available) return false;
            available -= shot.jpeg.length;
            return true;
          });
        }
      } catch { /* Screenshots are supplemental. */ }
      this.options.signal?.throwIfAborted();
      if (manifest.pages.some(page => page.screenshots?.length !== 2)) manifest.warnings.push('Some source screenshots were unavailable. Text and approved assets are still available.');
    }
    manifest.warnings = [...new Set(manifest.warnings)];
    return manifest;
  }
}
export function assertUsefulPage(html: string) {
  const $ = load(html);
  $('script,style,noscript,template,iframe,[hidden]').remove();
  if ($('body').text().replace(/\s+/g, ' ').trim().length < 40) throw new WebsiteImportError('JAVASCRIPT', 'This page has too little public HTML to import. It may require JavaScript or sign-in. Upload source code or screenshots instead.');
}
export function extractStyles(css: string): string[] {
  const result: string[] = [];
  try {
    const root = postcss.parse(css.slice(0, 512 * 1024));
    root.walkDecls(decl => {
      if (result.length >= 150 || !/^(?:color|background-color|font-family|font-size|font-weight|line-height|letter-spacing|border-radius|gap|padding(?:-[a-z]+)?|margin(?:-[a-z]+)?|max-width|display|grid-template-columns)$/.test(decl.prop)) return;
      if (/url\s*\(|expression\s*\(|[<>]/i.test(decl.value)) return;
      const selector = decl.parent?.type === 'rule' ? String((decl.parent as import('postcss').Rule).selector).slice(0, 200).replace(/[<>]/g, '') : '';
      result.push(`${selector ? selector + ' → ' : ''}${decl.prop}: ${decl.value.slice(0, 120)}`);
    });
  } catch { /* Invalid styles are never executed or copied as source. */ }
  return [...new Set(result)];
}
