import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { WebsiteCrawler, extractStyles } from '../services/website-import/crawler.js';
import { challengeDetected, websiteUrl, parseRobots, robotsAllows } from '../services/website-import/policy.js';
import { selectedCandidates } from '../services/website-import/service.js';
import { IMPORT_BUILD_TOOLS } from '../../src/lib/builder/website-import.js';
import { withWebsiteReferencesOnly } from '../services/website-import/context.js';
import { createPublicImageDownloader } from '../services/RemoteImageImportService.js';

const html = (title = 'Garden Studio', extra = '') => `<html><head><title>${title}</title><meta name="description" content="A garden designed around you."></head><body><h1>${title}</h1><p>Thoughtful garden design and planting for beautiful outdoor spaces.</p>${extra}</body></html>`;
type Reply = { status?: number; body?: string | Buffer; type?: string; headers?: Record<string, string> };
function fixture(responses: Record<string, Reply | ((count: number) => Reply)>, address = '93.184.216.34') {
  const requests: string[] = [], counts = new Map<string, number>();
  const crawler = new WebsiteCrawler('https://garden.fixture.test/', { paceMs: 0, io: {
    resolveHostname: async () => [{ address, family: 4 }],
    request: async options => {
      const path = String(options.path); requests.push(path); counts.set(path, (counts.get(path) || 0) + 1);
      assert.equal(options.method, 'GET'); assert.equal(options.rejectUnauthorized, true);
      const supplied = responses[path]; assert.ok(supplied, `Unexpected request: ${path}`);
      const value = typeof supplied === 'function' ? supplied(counts.get(path)!) : supplied;
      const body = Buffer.from(value.body || '');
      return { statusCode: value.status ?? 200, headers: { 'content-type': value.type || (path === '/robots.txt' ? 'text/plain' : 'text/html'), 'content-length': String(body.length), ...value.headers }, body: Readable.from([body]) };
    },
  } });
  return { crawler, requests };
}
const robots = { body: 'User-agent: *\nAllow: /' };
test('discovery finds links without requesting child pages; unsafe routes remain unavailable', async () => {
  const f = fixture({ '/robots.txt': robots, '/': { body: html('Garden Studio', '<nav><a href="/about">About</a><a href="/logout">Log out</a><a href="https://other.test/">Other</a><a href="/about#team">Team</a></nav>') } });
  const result = await f.crawler.discover('https://garden.fixture.test/');
  assert.deepEqual(f.requests, ['/robots.txt', '/']);
  assert.equal(result.candidates.length, 3);
  assert.ok(result.candidates.find(c => c.route === '/logout')?.blocked);
  assert.equal(result.candidates.filter(c => c.route === '/about').length, 1);
});
test('bounded sitemap discovery reads declared inventories only', async () => {
  const f = fixture({ '/robots.txt': { body: 'User-agent: *\nAllow: /\nSitemap: https://garden.fixture.test/pages.xml' }, '/': { body: html() }, '/pages.xml': { body: '<urlset><url><loc>https://garden.fixture.test/services</loc></url></urlset>', type: 'application/xml' } });
  const result = await f.crawler.discover('https://garden.fixture.test/');
  assert.equal(result.candidates[1].route, '/services');
  assert.deepEqual(f.requests, ['/robots.txt', '/', '/pages.xml']);
});
test('sitemap entities are rejected without any external access', async () => {
  const f = fixture({ '/robots.txt': { body: 'Sitemap: https://garden.fixture.test/pages.xml' }, '/': { body: html() }, '/pages.xml': { body: '<!DOCTYPE x [<!ENTITY a SYSTEM "http://127.0.0.1/">]><urlset/>', type: 'application/xml' } });
  await assert.rejects(f.crawler.discover('https://garden.fixture.test/'), /unsupported declarations/);
  assert.equal(f.requests.length, 3);
});
test('robots disallow stops the starting page before a request', async () => {
  const f = fixture({ '/robots.txt': { body: 'User-agent: *\nDisallow: /' } });
  await assert.rejects(f.crawler.discover('https://garden.fixture.test/'), /does not permit/);
  assert.deepEqual(f.requests, ['/robots.txt']);
});
test('missing robots is read once; no guessed sitemap paths', async () => {
  const f = fixture({ '/robots.txt': { status: 404 }, '/': { body: html() } });
  await f.crawler.discover('https://garden.fixture.test/');
  assert.deepEqual(f.requests, ['/robots.txt', '/']);
});
for (const status of [401, 403, 404, 410, 429]) test(`page HTTP ${status} stops immediately without retry or other paths`, async () => {
  const f = fixture({ '/robots.txt': robots, '/': { status } });
  await assert.rejects(f.crawler.discover('https://garden.fixture.test/'), new RegExp(`HTTP ${status}`));
  assert.deepEqual(f.requests, ['/robots.txt', '/']);
});
for (const status of [200, 503]) test(`Cloudflare challenge with HTTP ${status} is never retried`, async () => {
  const f = fixture({ '/robots.txt': robots, '/': { status, body: '<title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/test"></script>' } });
  await assert.rejects(f.crawler.discover('https://garden.fixture.test/'), /CAPTCHA/);
  assert.deepEqual(f.requests, ['/robots.txt', '/']);
});
test('Google unusual traffic challenge stops without retry', async () => {
  const f = fixture({ '/robots.txt': robots, '/': { body: '<html>Our systems have detected unusual traffic from your computer network.</html>' } });
  await assert.rejects(f.crawler.discover('https://garden.fixture.test/'), /CAPTCHA/);
  assert.equal(f.requests.length, 2);
});
test('normal contact CAPTCHA widget does not misclassify an otherwise public page', () => assert.equal(challengeDetected(html('Contact', '<div class="g-recaptcha"></div>')), false));
test('temporary server failure retries exactly once', async () => {
  const f = fixture({ '/robots.txt': robots, '/': count => count === 1 ? { status: 502 } : { body: html() } });
  await f.crawler.discover('https://garden.fixture.test/');
  assert.deepEqual(f.requests, ['/robots.txt', '/', '/']);
});
test('persistent server failure stops after one retry', async () => {
  const f = fixture({ '/robots.txt': robots, '/': { status: 503 } });
  await assert.rejects(f.crawler.discover('https://garden.fixture.test/'), /HTTP 503/);
  assert.deepEqual(f.requests, ['/robots.txt', '/', '/']);
});
for (const destination of ['https://127.0.0.1/', 'https://other.fixture.test/', 'https://garden.fixture.test/logout', 'https://garden.fixture.test/?action=delete']) test(`redirect denied before connecting: ${destination}`, async () => {
  const f = fixture({ '/robots.txt': robots, '/': { status: 302, headers: { location: destination } } });
  await assert.rejects(f.crawler.discover('https://garden.fixture.test/'));
  assert.equal(f.requests.length, 2);
});
test('HTTPS downgrade redirect reports the cause without following or upgrading its destination', async () => {
  const f = fixture({ '/robots.txt': robots, '/': { status: 308, headers: { location: 'http://garden.fixture.test/canonical/' } } });
  await assert.rejects(f.crawler.discover('https://garden.fixture.test/'), /redirects from HTTPS to insecure HTTP/);
  assert.deepEqual(f.requests, ['/robots.txt', '/']);
});

test('private DNS never reaches the HTTP transport', async () => {
  const f = fixture({}, '169.254.169.254');
  await assert.rejects(f.crawler.discover('https://garden.fixture.test/'));
  assert.equal(f.requests.length, 0);
});
test('action paths, ambiguous encodings and query strings are denied', () => {
  for (const path of ['/log%6Fut', '/%252fadmin', '/a%2Fdelete', '/api', '/?page=2', '/reset-password', '/a/../delete']) assert.throws(() => websiteUrl(`https://garden.fixture.test${path}`), path);
  assert.equal(websiteUrl('https://garden.fixture.test/about#team').pathname, '/about');
});
test('robots combines matching groups, uses longest rule, allow on tie and encoded paths', () => {
  const { rules } = parseRobots('User-agent: *\nDisallow: /\nUser-agent: BumpAI-Importer\nDisallow: /private\nAllow: /private/public\nUser-agent: BumpAI-Importer\nDisallow: /café\nAllow: /private/public');
  assert.equal(robotsAllows(rules, '/about'), true);
  assert.equal(robotsAllows(rules, '/private/user'), false);
  assert.equal(robotsAllows(rules, '/private/public'), true);
  assert.equal(robotsAllows(rules, '/caf%C3%A9'), false);
});
test('selected-page capture collects shared style references, metadata and verified local images', async () => {
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#00ff00' } }).png().toBuffer();
  const f = fixture({ '/robots.txt': robots, '/': { body: html('Garden', '<link rel="stylesheet" href="/style.css"><img src="/garden.png"><a href="/about">About</a><script>fetch("/delete")</script>') }, '/about': { body: html('About') }, '/style.css': { type: 'text/css', body: 'body {color:#123456; font-family: Arial; background: url(https://bad.test/x)}' }, '/garden.png': { type: 'image/png', body: png } });
  const candidates = ['/', '/about'].map((route, i) => ({ id: String(i), url: `https://garden.fixture.test${route}`, route, label: route, source: 'navigation' as const }));
  const result = await f.crawler.capture(candidates);
  assert.equal(result.pages.length, 2); assert.equal(result.assets.length, 1);
  assert.match(result.assets[0].localPath, /^public\/imported-assets\/[a-f0-9]{64}\.png$/);
  assert.deepEqual(Buffer.from(result.assets[0].base64, 'base64'), png);
  assert.ok(result.pages[0].styles.includes('body → color: #123456'));
  assert.equal(result.pages[0].description, 'A garden designed around you.');
  assert.doesNotMatch(result.pages[0].reference, /fetch\(/);
  assert.deepEqual(f.requests, ['/robots.txt', '/', '/style.css', '/garden.png', '/about']);
});
test('selection rejects forged, duplicate, blocked and over-budget IDs', () => {
  const candidate = { id: 'one', url: 'https://garden.fixture.test/', route: '/', label: 'Home', source: 'navigation' as const };
  for (const ids of [[], ['forged'], ['one', 'one'], Array(6).fill('one')]) assert.throws(() => selectedCandidates([candidate], ids));
  assert.throws(() => selectedCandidates([{ ...candidate, blocked: 'denied' }], ['one']));
  assert.equal(selectedCandidates([candidate], ['one']).length, 1);
});
test('JavaScript-only source returns a clear limitation without executing scripts', async () => {
  const f = fixture({ '/robots.txt': robots, '/': { body: '<html><body><div id="root"></div><script src="/app.js"></script></body></html>' } });
  await assert.rejects(f.crawler.discover('https://garden.fixture.test/'), /JavaScript/);
  assert.equal(f.requests.length, 2);
});
test('CSS is reference-only and executable or remote values are excluded', () => {
  assert.deepEqual(extractStyles('a{color:red;background-color:url(https://bad.test/x);width:expression(alert(1));font-family:Arial}'), ['a → color: red', 'a → font-family: Arial']);
});
test('website import tools cannot enable shell, remote fetch, connector or publication operations', () => {
  for (const tool of ['run_shell_command', 'import_remote_image', 'call_gateway_connection', 'publish_current_project', 'request_project_secret']) assert.equal(IMPORT_BUILD_TOOLS.has(tool), false);
  assert.ok(IMPORT_BUILD_TOOLS.has('build_project')); assert.ok(IMPORT_BUILD_TOOLS.has('read_imported_page'));
});
test('build-time image preparation cannot bypass the approved-reference network policy', async () => {
  let calls = 0;
  const download = createPublicImageDownloader({ resolveHostname: async () => { calls++; return [{ address: '93.184.216.34', family: 4 }]; } });
  await assert.rejects(withWebsiteReferencesOnly(() => download('https://garden.fixture.test/image.png')), /saved website assets only/);
  assert.equal(calls, 0);
});
