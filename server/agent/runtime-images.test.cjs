const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { chromium } = require('playwright');
const { createRuntimeImageCheck } = require('./runtime-images');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');

test('image checks observe normal Chromium loading and layout', async t => {
    const documents = new Map();
    const requests = [];
    const server = http.createServer((request, response) => {
        const pathname = new URL(request.url, 'http://localhost').pathname;
        requests.push(pathname);
        if (documents.has(pathname)) {
            response.writeHead(200, { 'content-type': 'text/html' });
            response.end(`<!doctype html><meta charset="utf-8"><style>body{margin:0}img{display:block}</style>${documents.get(pathname)}`);
        } else if (pathname === '/hung.png') {
            // Keep pending until the test's browser context closes the socket.
        } else if (pathname === '/bad.png') {
            response.writeHead(200, { 'content-type': 'image/png' });
            response.end('HTTP success, invalid image bytes');
        } else if (pathname === '/delayed.png') {
            setTimeout(() => { response.writeHead(200, { 'content-type': 'image/png' }); response.end(png); }, 300);
        } else {
            response.writeHead(200, { 'content-type': 'image/png' });
            response.end(png);
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    let sequence = 0;
    const fixture = async html => {
        const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
        const page = await context.newPage();
        const check = await createRuntimeImageCheck(page);
        const path = `/case-${++sequence}`;
        documents.set(path, html);
        await page.goto(`${origin}${path}`, { waitUntil: 'domcontentloaded' });
        return { page, close: () => context.close(), check: options => check.check({ timeoutMs: 1200, pollMs: 25, settleMs: 100, ...options }) };
    };

    await t.test('valid and delayed visible lazy images finish without changing their loading mode or layout', async () => {
        const f = await fixture('<img alt="Immediate" src="/ok.png" width="120" height="180"><img alt="Delayed" src="/delayed.png" loading="lazy" width="120" height="180">');
        try {
            const result = await f.check();
            assert.deepEqual(result, { errors: [], checkedImages: 2 });
            assert.deepEqual(await f.page.locator('img').last().evaluate(img => ({
                loading: img.loading, width: img.width, height: img.height, complete: img.complete, naturalWidth: img.naturalWidth,
            })), { loading: 'lazy', width: 120, height: 180, complete: true, naturalWidth: 1 });
        } finally { await f.close(); }
    });

    await t.test('HTTP 200 with undecodable bytes fails even when onError swaps in a working fallback', async () => {
        const f = await fixture('<img alt="Original product" src="/bad.png?token=secret-canary#private-canary" width="120" height="180" onerror="this.onerror=null;this.src=\'/ok.png\'">');
        try {
            const result = await f.check();
            assert.equal(result.errors.length, 1);
            assert.match(result.errors[0], /Original product.*bad\.png\?token=.*failed to load or decode/);
            assert.doesNotMatch(JSON.stringify(result), /secret-canary|private-canary/);
            assert.equal(await f.page.locator('img').evaluate(img => img.naturalWidth), 1);
        } finally { await f.close(); }
    });

    await t.test('captured image errors remain failures if onError removes the element', async () => {
        const f = await fixture('<img alt="Removed product" src="/bad.png" onerror="this.remove()">');
        try {
            const result = await f.check();
            assert.equal(result.checkedImages, 0);
            assert.equal(result.errors.length, 1);
            assert.match(result.errors[0], /Removed product.*failed to load or decode/);
        } finally { await f.close(); }
    });

    await t.test('a visible image that never completes reports a bounded deadline', async () => {
        const f = await fixture('<img alt="Still loading" src="/hung.png" width="120" height="180">');
        try {
            const started = Date.now();
            const result = await f.check({ timeoutMs: 350 });
            assert.ok(Date.now() - started < 1500);
            assert.match(result.errors[0], /Still loading.*did not finish loading.*deadline/);
        } finally { await f.close(); }
    });

    await t.test('offscreen, hidden, and clipped lazy images are not forced to load or scrolled into view', async () => {
        const before = requests.filter(path => path === '/offscreen.png').length;
        const f = await fixture(`
            <img alt="Visible" src="/ok.png" width="120" height="180">
            <img alt="Offscreen" src="/offscreen.png" loading="lazy" width="120" height="180" style="position:absolute;top:20000px">
            <div style="display:none"><img src="/hung.png" loading="lazy" width="120" height="180"></div>
            <div style="width:200px;height:100px;overflow:hidden"><img alt="Clipped" src="/hung.png" loading="lazy" width="120" height="180" style="margin-top:200px"></div>`);
        try {
            assert.deepEqual(await f.check(), { errors: [], checkedImages: 1 });
            assert.equal(requests.filter(path => path === '/offscreen.png').length, before);
            assert.equal(await f.page.evaluate(() => scrollY), 0);
            assert.equal(await f.page.locator('img[alt="Offscreen"]').getAttribute('loading'), 'lazy');
        } finally { await f.close(); }
    });

    await t.test('a zero-height image in a visible aspect frame is reported without repairing its layout', async () => {
        const f = await fixture('<div style="width:160px;aspect-ratio:2/3"><img alt="Collapsed artwork" src="/ok.png" loading="lazy" style="width:100%;height:0"></div>');
        try {
            const result = await f.check({ timeoutMs: 250 });
            assert.match(result.errors[0], /Collapsed artwork.*zero rendered height.*stable layout/);
            assert.equal(await f.page.locator('img').evaluate(img => img.getBoundingClientRect().height), 0);
        } finally { await f.close(); }
    });

    await t.test('ordinary zero-size pixels and hidden aspect frames do not create image layout errors', async () => {
        const f = await fixture('<img alt="Pixel" src="/ok.png" width="0" height="0"><div style="display:none;width:160px;aspect-ratio:2/3"><img src="/hung.png" loading="lazy" style="width:100%;height:0"></div>');
        try { assert.deepEqual(await f.check(), { errors: [], checkedImages: 0 }); }
        finally { await f.close(); }
    });
});
