const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { chromium } = require('playwright');
const { createRuntimeBrandProbe } = require('./runtime-brand');

// A real browser resolves the colour spaces this probe exists to handle, so
// this runs with the other browser checks (runtime-favicon, runtime-images)
// rather than in CI, which installs no Playwright browser:
//   npx playwright install chromium && node --test server/agent/runtime-brand.test.cjs
// Run this through npm run test:browser after installing Chromium.

async function pageShowing(t, head) {
    const server = http.createServer((_request, response) => {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end(`<!doctype html><html><head>${head}</head><body><div id="root">App</div></body></html>`);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
    return page;
}

test('the compiled primary utility is resolved to sRGB from any colour space', async t => {
    // oklch is what Tailwind v4 emits; the browser converts it, not Bump.
    const page = await pageShowing(t, '<style>:root{--primary:oklch(0.55 0.21 264)}.bg-primary{background-color:var(--primary)}</style>');
    const brand = await createRuntimeBrandProbe(page).read();
    assert.match(brand.color, /^#[0-9a-f]{6}$/);
    assert.notEqual(brand.color, '#000000');
    const [red, green, blue] = [1, 3, 5].map(index => parseInt(brand.color.slice(index, index + 2), 16));
    assert.ok(blue > red && blue > green, `expected a blue primary, got ${brand.color}`);
});

test('a theme custom property is used when the utility is absent from the build', async t => {
    const page = await pageShowing(t, '<style>:root{--color-primary:#2563eb}</style>');
    assert.deepEqual(await createRuntimeBrandProbe(page).read(), { color: '#2563eb' });
});

test('the utility wins over an unrelated theme property', async t => {
    const page = await pageShowing(t, '<style>:root{--accent:#ff0000}.bg-primary{background-color:#00ff00}</style>');
    assert.deepEqual(await createRuntimeBrandProbe(page).read(), { color: '#00ff00' });
});

test('an app with no resolvable brand colour reports none instead of black', async t => {
    const page = await pageShowing(t, '<style>body{margin:0}</style>');
    assert.equal(await createRuntimeBrandProbe(page).read(), null);
});

test('a transparent or invalid token is rejected rather than rendered as a button', async t => {
    for (const style of ['.bg-primary{background-color:transparent}', ':root{--primary:not-a-color}', ':root{--primary:rgba(20,30,40,0.2)}']) {
        const page = await pageShowing(t, `<style>${style}</style>`);
        assert.equal(await createRuntimeBrandProbe(page).read(), null, style);
    }
});

test('probing leaves the application DOM untouched', async t => {
    const page = await pageShowing(t, '<style>.bg-primary{background-color:#2563eb}</style>');
    const before = await page.evaluate(() => document.body.innerHTML);
    await createRuntimeBrandProbe(page).read();
    assert.equal(await page.evaluate(() => document.body.innerHTML), before);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.bg-primary').length), 0);
});

test('a hostile page cannot fail the build or return a non-colour', async t => {
    const page = await pageShowing(t, '<style>:root{--primary:url(javascript:alert(1))}</style>');
    assert.equal(await createRuntimeBrandProbe(page).read(), null);
    const closed = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const orphan = await closed.newPage();
    await closed.close();
    assert.equal(await createRuntimeBrandProbe(orphan).read(), null);
});
