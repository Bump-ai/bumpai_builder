import { load } from 'cheerio';
import { chromium } from 'playwright';
import type { WebsiteSourceScreenshot, PreviewViewport } from '../../../src/lib/builder/website-import.js';

type Resource = { type: string; body: Buffer };
export interface SourceDocument { url: string; html: string }
const CSP = "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'";
const views: Record<PreviewViewport, { width: number; height: number }> = {
  desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 },
};

export function staticSourceHtml(html: string): string {
  const $ = load(html);
  $('script, noscript, base, iframe, frame, frameset, object, embed, portal, applet, meta[http-equiv], link:not([rel="stylesheet"])').remove();
  // Historical documents rarely include this; keep the capture at the actual viewport width.
  if (!$('meta[name="viewport"]').length) $('head').prepend('<meta name="viewport" content="width=device-width, initial-scale=1">');
  return $.html();
}

/** Replay approved bytes in an offline browser. Every other request is aborted. */
export async function renderSourceScreenshots(documents: SourceDocument[], resources: Map<string, Resource>, parent: AbortSignal) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(25_000)]);
  signal.throwIfAborted();
  const browser = await chromium.launch({
    headless: true, timeout: 7000,
    ...(process.platform === 'win32' ? { channel: 'chrome' } : {}),
    args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const cancel = () => { void browser.close().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const result = new Map<string, WebsiteSourceScreenshot[]>();
  try {
    for (const document of documents) {
      const screenshots: WebsiteSourceScreenshot[] = [];
      result.set(document.url, screenshots);
      const html = staticSourceHtml(document.html);
      for (const [viewport, dimensions] of Object.entries(views) as [PreviewViewport, typeof views.desktop][]) {
        if (signal.aborted) return result;
        const context = await browser.newContext({ viewport: dimensions, javaScriptEnabled: false, offline: true, serviceWorkers: 'block', reducedMotion: 'reduce' });
        try {
          await context.routeWebSocket('**/*', socket => socket.close());
          await context.route('**/*', async route => {
            const request = route.request();
            if (request.method() !== 'GET') return route.abort();
            if (request.isNavigationRequest()) {
              if (request.url() !== document.url) return route.abort();
              return route.fulfill({ body: html, contentType: 'text/html; charset=utf-8', headers: { 'Content-Security-Policy': CSP } });
            }
            const resource = resources.get(request.url());
            if (!resource || !['stylesheet', 'image'].includes(request.resourceType())) return route.abort();
            return route.fulfill({ body: resource.body, contentType: resource.type });
          });
          const page = await context.newPage();
          await page.goto(document.url, { waitUntil: 'load', timeout: 4500 });
          const jpeg = await page.screenshot({ type: 'jpeg', quality: 68, animations: 'disabled', timeout: 3500 });
          if (jpeg.length <= 300_000) screenshots.push({ viewport, jpeg: jpeg.toString('base64') });
        } catch {
          // Source images are optional; a browser failure must not discard captured page content.
        } finally { await context.close().catch(() => {}); }
      }
    }
    return result;
  } finally {
    signal.removeEventListener('abort', cancel);
    await browser.close().catch(() => {});
  }
}
