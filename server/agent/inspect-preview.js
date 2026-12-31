const VIEWPORTS = { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } };
const ORIGIN = 'http://localhost:5173';
const safePath = path => typeof path === 'string' && path.length <= 240 &&
  /^\/(?:[A-Za-z0-9_~.-]+\/)*[A-Za-z0-9_~.-]*$/.test(path) &&
  !path.split('/').some(part => part === '.' || part === '..' || part === '_agent');
const validInspection = ({ path, viewport } = {}) => safePath(path) && Object.hasOwn(VIEWPORTS, viewport);

async function inspectPreview(input, signal) {
  if (!validInspection(input)) throw new Error('Invalid preview route or viewport.');
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true, timeout: 8000 });
  const cancel = () => { void browser.close().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    const context = await browser.newContext({ viewport: VIEWPORTS[input.viewport], serviceWorkers: 'block', reducedMotion: 'reduce' });
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== ORIGIN || request.method() !== 'GET' || url.pathname.startsWith('/_agent')) return route.abort();
      try {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 5000 });
        if (response.status() >= 300 && response.status() < 400) return route.abort();
        await route.fulfill({ response });
      } catch { await route.abort().catch(() => {}); }
    });
    const page = await context.newPage();
    const faults = new Set();
    page.on('pageerror', error => { if (faults.size < 5) faults.add(error.name); });
    const response = await page.goto(ORIGIN + '/#' + input.path, { waitUntil: 'domcontentloaded', timeout: 12000 });
    if (!response?.ok()) throw new Error('Preview document could not load.');
    await require('./screenshot-readiness').waitForScreenshotReady(page, { minReadyMs: 600, timeoutMs: 6500, pollMs: 200, stableSamples: 3 });
    await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 750))]));
    const metrics = await page.evaluate(() => ({
      title: document.title.slice(0, 200),
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
      brokenImages: Array.from(document.images).filter(image => image.complete && !image.naturalWidth).length,
    }));
    const jpeg = await page.screenshot({ type: 'jpeg', quality: 68, animations: 'disabled', timeout: 5000 });
    if (jpeg.length > 300_000) throw new Error('Preview screenshot exceeds the size limit.');
    return { jpeg: jpeg.toString('base64'), ...metrics, scriptErrors: faults.size };
  } finally {
    signal.removeEventListener('abort', cancel);
    await browser.close().catch(() => {});
  }
}

module.exports = { inspectPreview, validInspection, safePath };
