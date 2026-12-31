const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { createRuntimeDiagnostics, diagnosticUrl } = require('./runtime-diagnostics');

const request = (url, resourceType = 'image', method = 'GET', networkError = 'net::ERR_NAME_NOT_RESOLVED') => ({
    url: () => url, resourceType: () => resourceType, method: () => method,
    failure: () => networkError === null ? null : { errorText: networkError },
});
const response = (url, type = 'image', status = 404, method = 'GET') => ({
    request: () => request(url, type, method), status: () => status, statusText: () => status === 404 ? 'Not Found' : '',
});
const consoleMessage = (text, url = '', type = 'error') => ({
    text: () => text, type: () => type, location: () => ({ url, lineNumber: 0, columnNumber: 0 }),
});
const fixture = () => { const page = new EventEmitter(); return { page, diagnostics: createRuntimeDiagnostics(page) }; };

test('HTTP failures include status, request method, resource type and exact asset path without requestfailed', () => {
    const { page, diagnostics } = fixture();
    const url = 'https://sprites.example.test/pokemon/25.png';
    page.emit('console', consoleMessage('Failed to load resource: the server responded with a status of 404 ()', url));
    page.emit('response', response(url));
    assert.deepEqual(diagnostics.result().errors, [`HTTP Error: 404 Not Found [image] GET ${url}`]);
    assert.match(diagnostics.result().logs[0], /pokemon\/25\.png/);
});

test('broken application code, styles, documents, data and external media all remain fatal', () => {
    const { page, diagnostics } = fixture();
    for (const type of ['document', 'script', 'stylesheet', 'xhr', 'fetch', 'image', 'media', 'font']) {
        page.emit('response', response(`https://app.example.test/${type}`, type, type === 'fetch' ? 403 : 404, type === 'fetch' ? 'POST' : 'GET'));
    }
    const errors = diagnostics.result().errors;
    assert.equal(errors.length, 8);
    assert.ok(errors.some(error => error.includes('403 [fetch] POST')));
    assert.ok(errors.some(error => error.includes('404 Not Found [image]')));
});

test('transport failures include endpoint and resource type, including fetch failures without console output', () => {
    const { page, diagnostics } = fixture();
    for (const type of ['script', 'stylesheet', 'fetch', 'image']) page.emit('requestfailed', request(`https://offline.example.test/${type}`, type));
    page.emit('requestfailed', request('https://offline.example.test/unknown', 'xhr', 'GET', null));
    assert.equal(diagnostics.result().errors.length, 5);
    assert.match(diagnostics.result().errors[2], /\[fetch\] GET https:\/\/offline\.example\.test\/fetch - net::ERR_NAME_NOT_RESOLVED/);
    assert.match(diagnostics.result().errors[4], /Unknown network failure/);
});

test('generic browser messages deduplicate only the exact URL and matching failure regardless of arrival order', () => {
    const { page, diagnostics } = fixture();
    const url = 'https://app.example.test/data';
    page.emit('response', response(url, 'fetch', 503));
    page.emit('console', consoleMessage('Failed to load resource: the server responded with a status of 404 ()', url));
    page.emit('console', consoleMessage('Failed to load resource: the server responded with a status of 503 ()', ''));
    page.emit('console', consoleMessage('Failed to load resource: the server responded with a status of 503 ()', `${url}/other`));
    page.emit('console', consoleMessage('Failed to load resource: the server responded with a status of 503 ()', url));
    page.emit('console', consoleMessage('Saving this record failed', url));
    page.emit('requestfailed', request(`${url}/offline`, 'fetch'));
    page.emit('console', consoleMessage('Failed to load resource: net::ERR_NAME_NOT_RESOLVED', `${url}/offline`));
    const errors = diagnostics.result().errors;
    assert.equal(errors.length, 6);
    assert.equal(errors.filter(error => error.startsWith('Console Error:')).length, 4);
    assert.ok(errors.some(error => error.includes('Saving this record failed')));
});

test('different tokenized requests cannot collapse a distinct console error after URL redaction', () => {
    const { page, diagnostics } = fixture();
    page.emit('response', response('https://app.example.test/data?token=first'));
    page.emit('console', consoleMessage('Failed to load resource: the server responded with a status of 404 ()', 'https://app.example.test/data?token=second'));
    const errors = diagnostics.result().errors;
    assert.equal(errors.length, 2);
    assert.doesNotMatch(JSON.stringify(errors), /first|second/);
});

test('diagnostics redact URL credentials, query values and fragments in errors, locations and logs', () => {
    const { page, diagnostics } = fixture();
    const url = 'https://alice:password-canary@app.example.test/data?access_token=token-canary&filter=customer-canary#fragment-canary';
    page.emit('response', response(url, 'fetch'));
    page.emit('console', consoleMessage(`Cannot fetch ${url}`, url));
    page.emit('pageerror', new Error(`Request failed ${url}`));
    diagnostics.addError(`Navigation failed: ${url}`);
    const result = JSON.stringify(diagnostics.result());
    assert.doesNotMatch(result, /alice|password-canary|token-canary|customer-canary|fragment-canary/);
    assert.match(result, /app\.example\.test\/data\?access_token=/);
    assert.match(result, /redacted/);
    assert.equal(diagnosticUrl('data:text/plain,secret'), '[data: URL]');
    assert.equal(diagnosticUrl('not a URL with secret'), '[unknown URL]');
});

test('application console errors, uncaught exceptions and page crashes remain failures; warnings remain logs', () => {
    const { page, diagnostics } = fixture();
    page.emit('console', consoleMessage('React DevTools [HMR] failed in application code', 'https://app.example.test/main.js'));
    page.emit('console', consoleMessage('An ordinary warning', '', 'warning'));
    page.emit('pageerror', new Error('Cannot read properties of undefined'));
    page.emit('crash');
    const result = diagnostics.result();
    assert.equal(result.errors.length, 3);
    assert.ok(result.errors.some(error => error.endsWith('(https://app.example.test/main.js:1:1)')));
    assert.ok(result.errors.some(error => error.startsWith('Uncaught Exception:')));
    assert.ok(result.errors.some(error => error.startsWith('Page crashed')));
    assert.ok(result.logs.some(log => log === '[warning] An ordinary warning'));
});

test('success responses do not fail and browser teardown cannot create false application failures', () => {
    const { page, diagnostics } = fixture();
    page.emit('response', response('https://app.example.test/main.js', 'script', 200));
    page.emit('response', response('https://app.example.test/redirect', 'document', 302));
    diagnostics.dispose();
    page.emit('requestfailed', request('https://app.example.test/poll', 'fetch', 'GET', 'net::ERR_ABORTED'));
    assert.deepEqual(diagnostics.result(), { errors: [], logs: [] });
    assert.equal(page.eventNames().length, 0);
});
