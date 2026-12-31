import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { localEnvironment } from './local-env.mjs';
import { localHttpFetch } from './local-http.mjs';

const env = localEnvironment();
Object.assign(process.env, env);
const { createStorage } = await import('../server/local/storage.ts');
const { createLocalAccessToken, LOCAL_USERS } = await import('../server/local/auth.ts');
const token = createLocalAccessToken(LOCAL_USERS[0]).token;
const api = async (route, method = 'GET', body) => {
  const response = await fetch(`${env.BUMP_LOCAL_API_ORIGIN}/api${route}`, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(response.ok, `${method} ${route}: ${response.status}`);
  return response.json();
};
const { project } = await api('/projects', 'POST', {
  name: `Content origin regression ${randomUUID()}`, workspaceId: '000000000000000000000101', templateId: '000000000000000000000201',
});
const host = `preview-${project.id}.bump.localhost:${env.BUMP_LOCAL_CONTENT_PORT}`;
const contentOrigin = `http://${host}`;
const prefix = `projects/user-local_owner/project-${project.aiProjectId}/preview/`;
const bucket = createStorage().bucket(env.GCP_BUCKET_NAME);
const html = '<!doctype html><html><head><link rel="stylesheet" href="/styles.css"></head><body><h1>Root assets</h1><img id="dynamic" alt="Dynamic asset"><img id="responsive" alt="Responsive asset" srcset="/images/check.svg 1x, /images/check.svg 2x"><output id="data"></output><script src="/app.js"></script></body></html>';
const js = `const filename = 'check.svg'; document.querySelector('#dynamic').src = '/images/' + filename; fetch('/data/example.json').then(r => r.json()).then(d => document.querySelector('#data').textContent = d.message); fetch('/media/check.wasm').then(r => r.arrayBuffer()).then(b => WebAssembly.compile(b)).then(() => document.body.dataset.wasm = 'loaded');`;
const assets = new Map([
  ['index.html', html], ['app.js', js],
  ['styles.css', 'body{color:rgb(12,34,56);background-image:url(/images/check.svg)}'],
  ['images/check.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="blue"/></svg>'],
  ['data/example.json', '{"message":"Root data loaded"}'],
  ['media/check.wasm', Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])],
]);
const browser = await chromium.launch({ headless: true });
try {
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await api(`/projects/${project.id}`)).project.status === 'active') break;
    assert.notEqual(attempt, 99, 'Initial project activation');
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  for (const [name, value] of assets) await bucket.file(`${prefix}${name}`).save(value, { resumable: false });
  const request = (pathname, headers = {}) => localHttpFetch(`${env.BUMP_LOCAL_CONTENT_ORIGIN}${pathname}`, { headers: { host, ...headers } });
  assert.equal((await request('/')).status, 401, 'Preview requires authentication');
  const handoff = await request(`/?token=${encodeURIComponent(token)}`);
  assert.equal(handoff.status, 302);
  assert.equal(handoff.headers.get('location'), `${contentOrigin}/`);
  const cookie = handoff.headers.get('set-cookie').split(';')[0];
  assert.ok(!handoff.headers.get('set-cookie').includes('Domain='), 'Preview cookie is host-only');
  assert.equal(await (await request('/', { cookie })).text(), html, 'HTML bytes are preserved');
  assert.equal(await (await request('/app.js', { cookie })).text(), js, 'JavaScript bytes are preserved');
  assert.equal(await (await request('/nested/route', { cookie })).text(), html, 'SPA routes fall back to index');
  assert.equal((await request('/media/check.wasm', { cookie })).headers.get('content-type'), 'application/wasm');
  const page = await browser.newPage();
  page.setDefaultTimeout(60_000);
  await page.goto(`${env.BUMP_LOCAL_APP_ORIGIN}/local-login`);
  await page.evaluate(src => {
    const iframe = document.createElement('iframe'); iframe.src = src; iframe.title = 'Origin regression'; document.body.append(iframe);
  }, `${contentOrigin}/?token=${encodeURIComponent(token)}`);
  const frame = page.frameLocator('iframe[title="Origin regression"]');
  await frame.getByText('Root data loaded', { exact: true }).waitFor();
  await frame.locator('body[data-wasm="loaded"]').waitFor();
  assert.equal(await frame.locator('#dynamic').evaluate(img => img.naturalWidth), 10);
  assert.equal(await frame.locator('#responsive').evaluate(img => img.naturalWidth), 10);
  assert.equal(await frame.locator('body').evaluate(body => getComputedStyle(body).color), 'rgb(12, 34, 56)');
  const cookies = await page.context().cookies(contentOrigin);
  assert.ok(cookies.some(c => c.domain === `preview-${project.id}.bump.localhost` && c.httpOnly));
  console.log('PASS isolated preview origin, host-only auth, unchanged source, dynamic assets, srcset, CSS, data, WASM, and SPA fallback');
} finally {
  await browser.close();
  await api(`/projects/${project.id}`, 'DELETE');
  await bucket.deleteFiles({ prefix });
}
