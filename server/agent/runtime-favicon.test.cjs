const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { chromium } = require('playwright');
const { createRuntimeFaviconCheck } = require('./runtime-favicon');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const starterVite = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" aria-hidden="true" role="img" class="iconify iconify--logos" width="31.88" height="32" preserveAspectRatio="xMidYMid meet" viewBox="0 0 256 257"><defs><linearGradient id="IconifyId1813088fe1fbc01fb466" x1="-.828%" x2="57.636%" y1="7.652%" y2="78.411%"><stop offset="0%" stop-color="#41D1FF"></stop><stop offset="100%" stop-color="#BD34FE"></stop></linearGradient><linearGradient id="IconifyId1813088fe1fbc01fb467" x1="43.376%" x2="50.316%" y1="2.242%" y2="89.03%"><stop offset="0%" stop-color="#FFEA83"></stop><stop offset="8.333%" stop-color="#FFDD35"></stop><stop offset="100%" stop-color="#FFA800"></stop></linearGradient></defs><path fill="url(#IconifyId1813088fe1fbc01fb466)" d="M255.153 37.938L134.897 252.976c-2.483 4.44-8.862 4.466-11.382.048L.875 37.958c-2.746-4.814 1.371-10.646 6.827-9.67l120.385 21.517a6.537 6.537 0 0 0 2.322-.004l117.867-21.483c5.438-.991 9.574 4.796 6.877 9.62Z"></path><path fill="url(#IconifyId1813088fe1fbc01fb467)" d="M185.432.063L96.44 17.501a3.268 3.268 0 0 0-2.634 3.014l-5.474 92.456a3.268 3.268 0 0 0 3.997 3.378l24.777-5.718c2.318-.535 4.413 1.507 3.936 3.838l-7.361 36.047c-.495 2.426 1.782 4.5 4.151 3.78l15.304-4.649c2.372-.72 4.652 1.36 4.15 3.788l-11.698 56.621c-.732 3.542 3.979 5.473 5.943 2.437l1.313-2.028l72.516-144.72c1.215-2.423-.88-5.186-3.54-4.672l-25.505 4.922c-2.396.462-4.435-1.77-3.759-4.114l16.646-57.705c.677-2.35-1.37-4.583-3.769-4.113Z"></path></svg>';
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#2563eb"/><path d="M8 24V8h8a5 5 0 0 1 0 10H8" stroke="white" fill="none" stroke-width="3"/></svg>';

test('favicon verification decodes every browser icon without changing the app', async t => {
    const documents = new Map();
    let externalRequests = 0;
    const externalServer = http.createServer((request, response) => { externalRequests++; response.end(png); });
    await new Promise(resolve => externalServer.listen(0, '127.0.0.1', resolve));
    t.after(() => { externalServer.closeAllConnections(); externalServer.close(); });
    const externalOrigin = `http://127.0.0.1:${externalServer.address().port}`;
    const server = http.createServer((request, response) => {
        const pathname = new URL(request.url, 'http://localhost').pathname;
        if (documents.has(pathname)) {
            const document = documents.get(pathname);
            response.writeHead(200, { 'content-type': 'text/html', ...document.headers });
            response.end(`<!doctype html><html><head>${document.head}</head><body><div id="root">Application content</div></body></html>`);
        } else if (pathname === '/hung.svg') {
            // Keep pending until the bounded checker aborts the request.
        } else if (pathname === '/missing.svg') {
            response.writeHead(404, { 'content-type': 'text/plain' }); response.end('Not found');
        } else if (pathname === '/fallback.svg') {
            response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><html><body>Application fallback</body></html>');
        } else if (pathname === '/corrupt.svg') {
            response.writeHead(200, { 'content-type': 'image/svg+xml' }); response.end('broken image bytes');
        } else if (pathname === '/pixel.png') {
            response.writeHead(200, { 'content-type': 'image/png' }); response.end(png);
        } else if (pathname === '/redirect.svg') {
            response.writeHead(302, { location: '/logo.svg' }); response.end();
        } else if (pathname === '/external-redirect.svg') {
            response.writeHead(302, { location: `${externalOrigin}/remote.png?token=redirect-secret` }); response.end();
        } else {
            response.writeHead(200, { 'content-type': 'image/svg+xml' });
            response.end(pathname === '/renamed-vite.svg' ? starterVite : svg);
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    let sequence = 0;
    const fixture = async (head, headers = {}) => {
        const context = await browser.newContext({ colorScheme: 'light' });
        const page = await context.newPage();
        // Prevent the app's own favicon loading from contacting the sentinel.
        // Playwright's API request client bypasses these browser routes, so a
        // mistaken verifier fetch would still reach and increment the server.
        await page.route(`${externalOrigin}/**`, route => route.abort());
        const documentPath = `/case-${++sequence}`;
        documents.set(documentPath, { head, headers });
        await page.goto(`${origin}${documentPath}`, { waitUntil: 'domcontentloaded' });
        return { page, context, close: () => context.close(), check: options => createRuntimeFaviconCheck(page).check({ timeoutMs: 1800, ...options }) };
    };

    await t.test('missing and empty icon declarations produce an actionable build error', async () => {
        for (const head of ['', '<link rel="icon" href="">', '<link rel="apple-touch-icon" href="/logo.svg">']) {
            const f = await fixture(head);
            try {
                const result = await f.check();
                assert.equal(result.errors.length, 1);
                assert.match(result.errors[0], /Favicon Error:.*(no explicit|empty href)/);
                assert.match(result.errors[0], /own logo.*public\/.*index\.html/);
            } finally { await f.close(); }
        }
    });

    await t.test('local SVG, PNG, shortcut and both theme variants decode with restrictive app CSP', async () => {
        const f = await fixture('<link rel="shortcut ICON" href="/logo.svg" media="(prefers-color-scheme: light)"><link rel="icon" href="/pixel.png" media="(prefers-color-scheme: dark)">', { 'content-security-policy': "default-src 'none'; img-src 'self'" });
        try {
            const before = await f.page.content();
            const pagesBefore = f.context.pages().length;
            assert.deepEqual(await f.check(), { errors: [], checkedIcons: 2 });
            assert.equal(await f.page.content(), before);
            assert.equal(f.context.pages().length, pagesBefore);
        } finally { await f.close(); }
    });

    await t.test('404, successful HTML fallback and corrupt image bytes all fail', async () => {
        for (const name of ['missing', 'fallback', 'corrupt']) {
            const f = await fixture(`<link rel="icon" href="/${name}.svg?token=private-canary#fragment-canary">`);
            try {
                const result = await f.check();
                assert.equal(result.errors.length, 1);
                assert.match(result.errors[0], name === 'missing' ? /HTTP 404/ : /did not decode.*HTML fallback/);
                assert.doesNotMatch(JSON.stringify(result), /private-canary|fragment-canary/);
            } finally { await f.close(); }
        }
    });

    await t.test('an inactive broken theme variant fails even when the active icon is valid', async () => {
        const f = await fixture('<link rel="icon" href="/logo.svg" media="(prefers-color-scheme: light)"><link rel="icon" href="/missing.svg" media="(prefers-color-scheme: dark)">');
        try {
            const result = await f.check();
            assert.equal(result.checkedIcons, 2);
            assert.equal(result.errors.length, 1);
            assert.match(result.errors[0], /missing.svg.*HTTP 404/);
        } finally { await f.close(); }
    });

    await t.test('embedded SVG and PNG images decode and corrupt data is never reflected', async () => {
        const percentEncodedPng = [...png].map(byte => `%${byte.toString(16).padStart(2, '0')}`).join('');
        const f = await fixture(`<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(svg)}"><link rel="icon" href="data:image/png;base64,${png.toString('base64')}"><link rel="icon" href="data:image/png,${percentEncodedPng}">`);
        try { assert.deepEqual(await f.check(), { errors: [], checkedIcons: 3 }); }
        finally { await f.close(); }
        const broken = await fixture('<link rel="icon" href="data:image/png;base64,cHJpdmF0ZS1wYXlsb2FkLWNhbmFyeQ==">');
        try {
            const result = await broken.check();
            assert.equal(result.errors.length, 1);
            assert.match(result.errors[0], /\[data: URL\].*did not decode/);
            assert.doesNotMatch(JSON.stringify(result), /cHJpdmF0|private-payload/);
        } finally { await broken.close(); }
    });

    await t.test('the checker does not fetch external URLs or follow external redirects', async () => {
        for (const href of [`${externalOrigin}/remote.png?token=external-secret`, '/external-redirect.svg']) {
            const f = await fixture(`<link rel="icon" href="${href}">`);
            try {
                const result = await f.check();
                assert.equal(result.errors.length, 1);
                assert.match(result.errors[0], /same-origin|redirects outside/);
                assert.doesNotMatch(JSON.stringify(result), /external-secret|redirect-secret/);
                assert.equal(externalRequests, 0);
            } finally { await f.close(); }
        }
    });

    await t.test('same-origin redirects remain supported', async () => {
        const f = await fixture('<link rel="icon" href="/redirect.svg">');
        try { assert.deepEqual(await f.check(), { errors: [], checkedIcons: 1 }); }
        finally { await f.close(); }
    });

    await t.test('temporary and non-image sources fail without disclosing payloads', async () => {
        for (const href of [`blob:${origin}/private-canary`, 'data:text/html,private-canary', 'javascript:privateCanary()']) {
            const f = await fixture(`<link rel="icon" href="${href}">`);
            try {
                const result = await f.check();
                assert.equal(result.errors.length, 1);
                assert.doesNotMatch(JSON.stringify(result), /private-canary|privateCanary/);
            } finally { await f.close(); }
        }
    });

    await t.test('a stalled icon has a bounded check deadline', async () => {
        const f = await fixture('<link rel="icon" href="/hung.svg">');
        try {
            const started = Date.now();
            const result = await f.check({ timeoutMs: 250 });
            assert.ok(Date.now() - started < 1500);
            assert.match(result.errors[0], /deadline/);
        } finally { await f.close(); }
    });

    await t.test('stock logo detection uses exact contents, never just a familiar filename', async () => {
        for (const href of [
            '/renamed-vite.svg',
            `data:image/svg+xml,${encodeURIComponent(starterVite)}`,
            `data:image/svg+xml;base64,${Buffer.from(starterVite).toString('base64')}`,
        ]) {
            const f = await fixture(`<link rel="icon" href="${href}">`);
            try {
                const result = await f.check();
                assert.equal(result.errors.length, 1);
                assert.match(result.errors[0], /stock Vite or React logo/);
                assert.doesNotMatch(JSON.stringify(result), /%3Csvg|PHN2Zy/);
            }
            finally { await f.close(); }
        }
        const custom = await fixture('<link rel="icon" href="/vite.svg"><link rel="icon" href="/react.svg">');
        try { assert.deepEqual(await custom.check(), { errors: [], checkedIcons: 2 }); }
        finally { await custom.close(); }
    });
});
