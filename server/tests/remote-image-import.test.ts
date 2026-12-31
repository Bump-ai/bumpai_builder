import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { LookupAddress } from 'node:dns';
import type { RequestOptions } from 'node:https';
import { PassThrough, Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import sharp from 'sharp';
import {
  createPublicHtmlDownloader, createPublicImageDownloader, downloadPublicImage, REMOTE_IMAGE_LIMITS, RemoteImageImportError,
  type PublicImageDownloaderDependencies, type PublicImageResponse,
} from '../services/RemoteImageImportService.js';
import { summarizeWebsite } from '../services/websiteReference.js';

const fixtureImage = (format: 'png' | 'jpeg' | 'webp' | 'gif' | 'avif' = 'png', width = 2, height = 2) =>
  sharp({ create: { width, height, channels: 4, background: '#8260db' } }).toFormat(format).toBuffer();
const publicAddresses: LookupAddress[] = [{ address: '93.184.216.34', family: 4 }];
function response(buffer: Buffer, contentType = 'image/png', statusCode = 200): PublicImageResponse {
  return { statusCode, headers: { 'content-type': contentType, 'content-length': String(buffer.length) }, body: Readable.from([buffer]) };
}
function fixture(overrides: Partial<PublicImageDownloaderDependencies> = {}) {
  const requests: RequestOptions[] = [];
  const lookups: string[] = [];
  const downloader = createPublicImageDownloader({
    resolveHostname: async hostname => { lookups.push(hostname); return publicAddresses; },
    request: async options => { requests.push(options); return response(await fixtureImage()); },
    ...overrides,
  });
  return { downloader, requests, lookups };
}
const code = (expected: string) => (error: unknown) => error instanceof RemoteImageImportError && error.code === expected;

test('website references accept bounded public HTML and omit scripts, hidden content and embeds', async () => {
  const page = Buffer.from('<title>Garden Studio</title><meta name="description" content="Landscape design"><h1>Make room for nature</h1><script>doNotIncludeScript()</script><p hidden>private canary</p><iframe src="http://localhost/"></iframe>');
  const url = 'https://example.test/garden';
  const download = createPublicHtmlDownloader({
    resolveHostname: async () => publicAddresses,
    request: async options => {
      assert.equal(Reflect.get(options.headers ?? {}, 'Accept'), 'text/html,application/xhtml+xml');
      return response(page, 'text/html; charset=utf-8');
    },
  });
  const downloaded = await download(url);
  const result = summarizeWebsite(downloaded.html, downloaded.url);
  assert.equal(result.title, 'Garden Studio');
  assert.match(result.reference, /Landscape design/);
  assert.match(result.reference, /h1: Make room for nature/);
  assert.doesNotMatch(result.reference, /localhost|private canary|doNotIncludeScript/);
});

test('website reference redirects cannot reach private destinations and non-HTML responses are rejected', async () => {
  let requestCount = 0;
  const redirect = createPublicHtmlDownloader({ resolveHostname: async () => publicAddresses, request: async () => {
    requestCount++;
    return { ...response(Buffer.alloc(0), 'text/html', 302), headers: { location: 'http://169.254.169.254/' } };
  } });
  await assert.rejects(redirect('https://example.test/'), code('REMOTE_IMAGE_URL_NOT_ALLOWED'));
  assert.equal(requestCount, 1);
  const json = createPublicHtmlDownloader({ resolveHostname: async () => publicAddresses, request: async () => response(Buffer.from('{}'), 'application/json') });
  await assert.rejects(json('https://example.test/'), code('REMOTE_HTML_CONTENT_TYPE'));
});

test('downloads decoded raster bytes with a canonical extension and content digest, using anonymous pinned GET', async () => {
  const png = await fixtureImage();
  let requestOptions: RequestOptions | undefined;
  let dnsCalls = 0;
  const downloader = createPublicImageDownloader({
    resolveHostname: async () => { dnsCalls += 1; return dnsCalls === 1 ? publicAddresses : [{ address: '127.0.0.1', family: 4 }]; },
    request: async options => {
      requestOptions = options;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const address = await new Promise((resolve, reject) => options.lookup!('images.example.test', {}, (error, value, family) => error ? reject(error) : resolve({ value, family })));
        assert.deepEqual(address, { value: publicAddresses[0].address, family: 4 });
      }
      const all = await new Promise((resolve, reject) => options.lookup!('images.example.test', { all: true }, (error, value) => error ? reject(error) : resolve(value)));
      assert.deepEqual(all, publicAddresses);
      return response(png);
    },
  });
  const result = await downloader('https://images.example.test/pokemon.png?width=400');
  assert.deepEqual(result, { buffer: png, mimeType: 'image/png', extension: 'png', sha256: createHash('sha256').update(png).digest('hex') });
  assert.equal(dnsCalls, 1, 'Socket DNS lookup must use the validated IP, never resolve the host a second time');
  assert.equal(requestOptions?.hostname, 'images.example.test');
  assert.equal(requestOptions?.servername, 'images.example.test');
  assert.equal(requestOptions?.path, '/pokemon.png?width=400');
  assert.equal(requestOptions?.port, 443);
  assert.equal(requestOptions?.method, 'GET');
  assert.equal(requestOptions?.agent, false);
  assert.equal(requestOptions?.rejectUnauthorized, true);
  assert.deepEqual(requestOptions?.headers, { Accept: 'image/png,image/jpeg,image/webp,image/gif,image/avif', 'Accept-Encoding': 'identity', 'User-Agent': 'Bump-Image-Importer/1.0' });
});

test('supports actual JPEG, WebP, GIF and AVIF decoding rather than trusting a URL extension', async () => {
  for (const format of ['jpeg', 'webp', 'gif', 'avif'] as const) {
    const bytes = await fixtureImage(format);
    const { downloader } = fixture({ request: async () => response(bytes, `image/${format}`) });
    const result = await downloader('https://images.example.test/asset.png');
    assert.equal(result.mimeType, `image/${format}`);
    assert.equal(result.extension, format === 'jpeg' ? 'jpg' : format);
    assert.deepEqual(result.buffer, bytes);
  }
});

test('HTTP uses only its default port and validated public IP literals require no DNS', async () => {
  const { downloader, requests, lookups } = fixture();
  await downloader('http://93.184.216.34:80/photo.png');
  assert.equal(requests[0].protocol, 'http:');
  assert.equal(requests[0].port, 80);
  assert.equal(requests[0].servername, undefined);
  assert.deepEqual(lookups, []);
});

test('rejects credentials, private literal addresses, alternative IP spellings, unsafe schemes and non-default ports before any I/O', async () => {
  const { downloader, requests, lookups } = fixture();
  const urls = [
    'file:///etc/passwd', 'data:image/png;base64,anything', 'ftp://images.example.test/a.png',
    'https://user:private-canary@images.example.test/a.png', 'https://images.example.test:8443/a.png',
    'https://images.example.test/a.png#private-canary', 'https://images.example.test/a\n.png',
    'http://localhost/a.png', 'http://host.docker.internal/a.png', 'http://metadata.google.internal/computeMetadata/v1/',
    'http://127.0.0.1/a.png', 'http://2130706433/a.png', 'http://0x7f000001/a.png', 'http://0177.0.0.1/a.png',
    'http://169.254.169.254/a.png', 'http://10.1.2.3/a.png', 'http://100.64.0.1/a.png', 'http://172.31.1.2/a.png',
    'http://192.168.1.2/a.png', 'http://192.0.2.1/a.png', 'http://198.19.1.2/a.png', 'http://240.0.0.1/a.png',
    'http://[::1]/a.png', 'http://[::ffff:127.0.0.1]/a.png', 'http://[::ffff:93.184.216.34]/a.png',
    'http://[64:ff9b::7f00:1]/a.png', 'http://[2002:7f00:1::]/a.png', 'http://[2001:db8::1]/a.png',
    'http://[fc00::1]/a.png', 'http://[fe80::1]/a.png', 'http://[ff02::1]/a.png',
  ];
  for (const url of urls) await assert.rejects(downloader(url), code('REMOTE_IMAGE_URL_NOT_ALLOWED'), url);
  assert.deepEqual(requests, []);
  assert.deepEqual(lookups, []);
});

test('rejects common signed/authenticated query forms, including encoded names, without exposing values', async () => {
  const { downloader, requests } = fixture();
  for (const query of ['access_token=private-canary', '%61pi_key=private-canary', 'X-Amz-Signature=private-canary', 'X-Goog-Credential=private-canary', 'Signature=private-canary', 'Key-Pair-Id=private-canary', 'sig=private-canary', '__token__=private-canary', 'auth_key=private-canary', 'hdnea=private-canary', 'accessKeyId=private-canary', 'q=eyJabcdefgh.abcdefgh.abcdefgh']) {
    await assert.rejects(downloader(`https://images.example.test/a.png?${query}`), error => {
      assert.ok(code('REMOTE_IMAGE_URL_NOT_ALLOWED')(error));
      assert.doesNotMatch(String(error), /private-canary|eyJabcdefgh/);
      return true;
    });
  }
  assert.deepEqual(requests, []);
});

test('rejects mixed DNS answers and private/reserved IPv6; accepts global IPv6 with a pinned socket lookup', async () => {
  for (const addresses of [
    [], [{ address: '127.0.0.1', family: 4 }], [...publicAddresses, { address: '10.0.0.5', family: 4 }],
    [{ address: '::ffff:169.254.169.254', family: 6 }], [{ address: '2001::1', family: 6 }],
    [{ address: '93.184.216.34', family: 6 }], [{ address: 'not-an-address', family: 4 }],
  ]) {
    const { downloader, requests } = fixture({ resolveHostname: async () => addresses });
    await assert.rejects(downloader('https://images.example.test/a.png'), code('REMOTE_IMAGE_URL_NOT_ALLOWED'));
    assert.deepEqual(requests, []);
  }
  const { downloader, requests } = fixture({ resolveHostname: async () => [{ address: '2606:4700:4700::1111', family: 6 }] });
  await downloader('https://images.example.test/a.png');
  assert.equal(requests[0].family, 6);
});

test('revalidates DNS on every redirect and blocks DNS rebinding before issuing a second request', async () => {
  let lookups = 0;
  let requests = 0;
  const redirectedBody = new PassThrough();
  const { downloader } = fixture({
    resolveHostname: async () => ++lookups === 1 ? publicAddresses : [{ address: '169.254.169.254', family: 4 }],
    request: async () => { requests += 1; return { statusCode: 302, headers: { location: '/other.png' }, body: redirectedBody }; },
  });
  await assert.rejects(downloader('https://images.example.test/a.png'), code('REMOTE_IMAGE_URL_NOT_ALLOWED'));
  assert.equal(lookups, 2);
  assert.equal(requests, 1);
  assert.equal(redirectedBody.destroyed, true);
});

test('redirects cannot reach private destinations, signed URLs or unsupported schemes', async () => {
  for (const location of ['http://127.0.0.1/private.png', 'https://images.example.test/a.png?token=private-canary', 'file:///etc/passwd']) {
    let requests = 0;
    const { downloader } = fixture({ request: async () => { requests += 1; return { statusCode: 302, headers: { location }, body: Readable.from([]) }; } });
    await assert.rejects(downloader('https://images.example.test/a.png'), code('REMOTE_IMAGE_URL_NOT_ALLOWED'));
    assert.equal(requests, 1);
  }
});

test('follows a bounded public redirect without carrying cookies or response credentials forward', async () => {
  const requests: RequestOptions[] = [];
  const png = await fixtureImage();
  const { downloader } = fixture({ request: async options => {
    requests.push(options);
    return requests.length === 1
      ? { statusCode: 302, headers: { location: 'https://cdn.example.test/final.png', 'set-cookie': ['private-cookie-canary'] }, body: Readable.from([]) }
      : response(png);
  } });
  await downloader('https://images.example.test/a.png');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].hostname, 'cdn.example.test');
  assert.equal(requests[1].servername, 'cdn.example.test');
  assert.doesNotMatch(JSON.stringify(requests), /private-cookie-canary/);
});

test('redirect loops and chains stop at a fixed limit', async () => {
  let requests = 0;
  const { downloader } = fixture({ request: async () => ({ statusCode: 302, headers: { location: `/hop-${++requests}.png` }, body: Readable.from([]) }) });
  await assert.rejects(downloader('https://images.example.test/start.png'), code('REMOTE_IMAGE_REDIRECT_LIMIT'));
  assert.equal(requests, REMOTE_IMAGE_LIMITS.maxRedirects + 1);
  const loop = fixture({ request: async () => ({ statusCode: 301, headers: { location: '/a.png' }, body: Readable.from([]) }) });
  await assert.rejects(loop.downloader('https://images.example.test/a.png'), code('REMOTE_IMAGE_REDIRECT_LIMIT'));
});

test('HTTP errors stay actionable; partial or non-image responses never become imported assets', async () => {
  for (const status of [401, 403, 404, 429, 500, 206, 304]) {
    const { downloader } = fixture({ request: async () => response(Buffer.from('private-canary'), 'text/html', status) });
    await assert.rejects(downloader('https://images.example.test/a.png'), error => {
      assert.ok(error instanceof RemoteImageImportError);
      assert.equal(error.code, 'REMOTE_IMAGE_HTTP_ERROR');
      assert.equal(error.statusCode, status);
      assert.match(error.message, new RegExp(`HTTP ${status}`));
      assert.doesNotMatch(error.message, /private-canary/);
      return true;
    });
  }
  for (const body of [Buffer.from('<html>Not an image</html>'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="http://169.254.169.254/"/></svg>')]) {
    const { downloader } = fixture({ request: async () => response(body) });
    await assert.rejects(downloader('https://images.example.test/a.png'), code('REMOTE_IMAGE_UNSUPPORTED_FORMAT'));
  }
  const png = await fixtureImage();
  await assert.rejects(fixture({ request: async () => response(png.subarray(0, 45)) }).downloader('https://images.example.test/a.png'), code('REMOTE_IMAGE_INVALID_IMAGE'));
  await assert.rejects(fixture({ request: async () => response(png, 'image/jpeg') }).downloader('https://images.example.test/a.png'), code('REMOTE_IMAGE_INVALID_RESPONSE'));
  const octet = await fixture({ request: async () => response(png, 'application/octet-stream') }).downloader('https://images.example.test/a.png');
  assert.equal(octet.mimeType, 'image/png');
});

test('rejects oversized declared and chunked bodies, misleading lengths, empty bodies and content encodings', async () => {
  const png = await fixtureImage();
  for (const candidate of [
    { ...response(png), headers: { 'content-length': String(REMOTE_IMAGE_LIMITS.maxBytes + 1) } },
    { statusCode: 200, headers: {}, body: Readable.from([Buffer.alloc(REMOTE_IMAGE_LIMITS.maxBytes), Buffer.from('x')]) },
  ]) {
    await assert.rejects(fixture({ request: async () => candidate }).downloader('https://images.example.test/a.png'), code('REMOTE_IMAGE_TOO_LARGE'));
    assert.equal(candidate.body.destroyed, true);
  }
  for (const headers of [{ 'content-length': '-1' }, { 'content-length': String(png.length + 1) }, { 'content-encoding': 'gzip' }]) {
    const candidate = { ...response(png), headers };
    await assert.rejects(fixture({ request: async () => candidate }).downloader('https://images.example.test/a.png'), code('REMOTE_IMAGE_INVALID_RESPONSE'));
    assert.equal(candidate.body.destroyed, true);
  }
  await assert.rejects(fixture({ request: async () => response(Buffer.alloc(0)) }).downloader('https://images.example.test/a.png'), code('REMOTE_IMAGE_INVALID_RESPONSE'));
});

test('bounds decoded dimensions even for highly compressed raster files', async () => {
  const png = await fixtureImage('png', REMOTE_IMAGE_LIMITS.maxDimension + 1, 1);
  await assert.rejects(fixture({ request: async () => response(png) }).downloader('https://images.example.test/a.png'), code('REMOTE_IMAGE_TOO_LARGE'));
  const tooManyPixels = await fixtureImage('png', 4001, 4001);
  await assert.rejects(fixture({ request: async () => response(tooManyPixels) }).downloader('https://images.example.test/a.png'), error => {
    assert.ok(error instanceof RemoteImageImportError);
    assert.ok(['REMOTE_IMAGE_TOO_LARGE', 'REMOTE_IMAGE_INVALID_IMAGE'].includes(error.code));
    return true;
  });
});

test('caller cancellation interrupts DNS waits and stalled body reads without exposing the abort reason', async () => {
  const dnsAbort = new AbortController();
  const dns = fixture({ resolveHostname: () => new Promise(() => {}) });
  const pending = dns.downloader('https://images.example.test/a.png', { signal: dnsAbort.signal });
  dnsAbort.abort(new Error('private-reason-canary'));
  await assert.rejects(pending, error => error instanceof Error && error.name === 'AbortError' && !error.message.includes('private-reason-canary'));
  assert.deepEqual(dns.requests, []);

  const body = new PassThrough();
  const bodyAbort = new AbortController();
  const bodyRead = fixture({ request: async () => ({ statusCode: 200, headers: {}, body }) }).downloader('https://images.example.test/a.png', { signal: bodyAbort.signal });
  await setImmediate();
  bodyAbort.abort();
  await assert.rejects(bodyRead, error => error instanceof Error && error.name === 'AbortError');
  assert.equal(body.destroyed, true);
});

test('one deadline covers DNS and cannot leave an unbounded pending import', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { downloader } = fixture({ resolveHostname: () => new Promise(() => {}) });
  const pending = downloader('https://images.example.test/a.png');
  const rejected = assert.rejects(pending, code('REMOTE_IMAGE_TIMEOUT'));
  t.mock.timers.tick(REMOTE_IMAGE_LIMITS.timeoutMs);
  await rejected;
});

test('default production entry point offers no localhost bypass and external errors stay sanitized', async () => {
  await assert.rejects(downloadPublicImage('http://127.0.0.1/private.png'), code('REMOTE_IMAGE_URL_NOT_ALLOWED'));
  const failedDns = fixture({ resolveHostname: async () => { throw new Error('private-dns-canary'); } });
  await assert.rejects(failedDns.downloader('https://images.example.test/a.png'), error => code('REMOTE_IMAGE_DNS_FAILED')(error) && !String(error).includes('private-dns-canary'));
  const failedSocket = fixture({ request: async () => { throw new Error('private-socket-canary'); } });
  await assert.rejects(failedSocket.downloader('https://images.example.test/a.png'), error => code('REMOTE_IMAGE_REQUEST_FAILED')(error) && !String(error).includes('private-socket-canary'));
});
