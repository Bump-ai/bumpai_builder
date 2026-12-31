import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { localDirectory, localEnvironment } from './local-env.mjs';
import { localHttpFetch } from './local-http.mjs';

const env = localEnvironment();
assert.equal(env.BUMP_LOCAL_LLM_MODE, 'fixture', 'Run fixture infrastructure acceptance with BUMP_LOCAL_LLM_MODE=fixture');
const health = await (await fetch(`${env.BUMP_LOCAL_API_ORIGIN}/api/internal/health`)).json();
assert.equal(health.localProviderMode, 'fixture', 'The running API must use fixture mode; these tests must not call live providers.');
const origin = env.BUMP_LOCAL_APP_ORIGIN;
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const browserErrors = [];
page.on('pageerror', error => browserErrors.push(error.message));
let token;
let projectId;
async function api(route, method = 'GET', body) {
  const response = await context.request.fetch(`${env.BUMP_LOCAL_API_ORIGIN}/api${route}`, {
    method, headers: { Authorization: `Bearer ${token}` }, data: body, timeout: 90_000,
  });
  assert.ok(response.ok(), `${method} ${route}: ${response.status()} ${(await response.text()).slice(0,300)}`);
  return response.json();
}
function contentFetch(url, options = {}) {
  const target = new URL(url);
  const headers = new Headers(options.headers);
  headers.set('host', target.host);
  return localHttpFetch(new URL(`${target.pathname}${target.search}`, env.BUMP_LOCAL_CONTENT_ORIGIN), {
    ...options, headers,
  });
}
async function until(label, predicate, timeout = 180_000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { const result = await predicate(); if (result) return result; } catch (error) { last = error; }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error(`Timed out: ${label}${last ? ` (${last.message})` : ''}`);
}
async function sourceWith(text) {
  return until(`saved source containing ${text}`, async () => {
    const bundle = await api(`/projects/${projectId}/source-bundle`);
    return bundle.files.find(file => file.path === 'src/App.tsx' && file.content?.includes(text));
  });
}
async function project() { const result = await api(`/projects/${projectId}`); return result.project || result; }
async function previewHeading(title) {
  await page.frameLocator('iframe[title="App preview"]').getByRole('heading', { name: title, exact: true }).waitFor({ timeout: 180_000 });
}
async function idleComposer() {
  await page.locator('[role="textbox"][aria-label="Message"][contenteditable="true"]').waitFor({ timeout: 180_000 });
}
async function signIn(target, role = 'owner') {
  await target.goto(`${origin}/auth/login`);
  await target.getByLabel('Email', { exact: true }).selectOption(`${role}@bump.local`);
  await target.getByLabel('Password', { exact: true }).fill('BumpLocal123!');
  await target.getByRole('button', { name: 'Sign in', exact: true }).click();
  await target.waitForURL('**/dashboard');
}

try {
  await signIn(page);
  await page.getByText('Local Workspace', { exact: true }).first().waitFor();
  token = await page.evaluate(async () => (await (await fetch('/api/auth/token')).json()).token);
  assert.ok(token);
  const resultPath = path.join(localDirectory, 'e2e-result.json');
  if (fs.existsSync(resultPath)) {
    const previous = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
    if (previous.projectId && previous.createdBy === 'local-acceptance') {
      const removed = await context.request.delete(`${env.BUMP_LOCAL_API_ORIGIN}/api/projects/${previous.projectId}`, { headers: { Authorization: `Bearer ${token}` } });
      assert.ok(removed.ok() || removed.status() === 404, `Previous acceptance demo cleanup: ${removed.status()}`);
    }
  }
  console.log('PASS browser login and seeded workspace');

  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Create a blue coffee shop called "Local Coffee Demo"');
  await page.getByRole('button', { name: 'Create App', exact: true }).click();
  const approval = page.getByRole('dialog').getByRole('button', { name: 'Create project', exact: true });
  await Promise.race([approval.waitFor(), page.waitForURL(/\/builder$/)]);
  if (await approval.isVisible()) await approval.click();
  await page.waitForURL(/\/projects\/[a-f0-9]{24}\/builder$/, { timeout: 60_000 });
  projectId = page.url().match(/\/projects\/([a-f0-9]{24})\//)[1];
  fs.writeFileSync(resultPath, JSON.stringify({ createdBy: 'local-acceptance', projectId }, null, 2));
  await api(`/projects/${projectId}`, 'PATCH', { name: 'Local Coffee Demo' });
  await sourceWith('const localRevision = 1;');
  await previewHeading('Local Coffee Demo');
  const preview = page.frameLocator('iframe[title="App preview"]');
  await preview.getByRole('button', { name: 'Try it · 0', exact: true }).click();
  await preview.getByRole('button', { name: 'Try it · 1', exact: true }).waitFor();
  const firstCheckpoint = (await project()).lastCheckpointId;
  assert.ok(firstCheckpoint);
  await idleComposer();
  console.log('PASS fixture model tool calls, real Docker build, saved checkpoint, interactive fixture preview');

  const liveElement = page.locator('iframe[title="App preview"]');
  await until('live preview before follow-up', async () => new URL(await liveElement.getAttribute('src')).hostname === '127.0.0.1');
  const liveFrame = await (await liveElement.elementHandle()).contentFrame();
  page.on('console', message => {
    if (message.text().startsWith('[vite]')) console.log('PREVIEW HMR:', message.text());
  });
  page.on('websocket', socket => {
    socket.on('framereceived', event => {
      try {
        const payload = JSON.parse(String(event.payload));
        if (payload.type === 'full-reload') console.log('PREVIEW FULL RELOAD:', JSON.stringify(payload));
      } catch {}
    });
  });
  await liveFrame.evaluate(() => { window.__bumpHmrAcceptance = 'same-document'; });
  let liveNavigations = 0;
  // HashRouter/bridge replaceState also emits framenavigated in Chromium.
  // Only a document navigation request represents an actual preview reload.
  const trackNavigation = request => {
    if (request.isNavigationRequest() && request.resourceType() === 'document' && request.frame() === liveFrame) {
      liveNavigations++;
      const url = new URL(request.url());
      console.log('PREVIEW DOCUMENT:', url.origin + url.pathname);
    }
  };
  page.on('request', trackNavigation);

  const swatch = { name: 'local-swatch.png', mimeType: 'image/png',
    buffer: await sharp({ create: { width: 16, height: 16, channels: 3, background: '#15803d' } }).png().toBuffer() };
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Change the title to "Sunny Cafe" and make it green');
  await page.locator('input[type=file][multiple]').last().setInputFiles(swatch);
  const uploadReceipt = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/uploads/chat-attachments'));
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const upload = await uploadReceipt;
  assert.ok(upload.ok(), `Chat attachment upload returned HTTP ${upload.status()}`);
  const { files: [uploaded] } = await upload.json();
  assert.ok(uploaded.path.startsWith('/app/.bumpai/attachments/'));
  const updatedSource = await sourceWith('const localRevision = 2;');
  assert.ok(updatedSource.content.includes('Sunny Cafe'));
  assert.ok(updatedSource.content.includes('#15803d'));
  await previewHeading('Sunny Cafe');
  const secondCheckpoint = (await project()).lastCheckpointId;
  assert.notEqual(firstCheckpoint, secondCheckpoint);
  await idleComposer();
  assert.equal(liveNavigations, 0, 'follow-up events and publishing must not navigate the live iframe');
  assert.equal(await liveFrame.evaluate(() => window.__bumpHmrAcceptance), 'same-document');
  await preview.getByRole('button', { name: 'Try it · 1', exact: true }).waitFor();
  page.off('request', trackNavigation);
  await page.reload();
  const thumbnail = page.getByRole('button', { name: 'Preview Image 1', exact: true }).locator('img');
  await thumbnail.waitFor();
  await thumbnail.evaluate(image => image.decode());
  const historyBytes = await thumbnail.evaluate(async image => Array.from(new Uint8Array(await (await fetch(image.currentSrc)).arrayBuffer())));
  assert.deepEqual(Buffer.from(historyBytes), swatch.buffer);
  console.log('PASS follow-up edit and second durable checkpoint');

  const restore = await api(`/projects/${projectId}/checkpoints/${firstCheckpoint}/restore`, 'POST', {});
  assert.ok(restore.operationId);
  await until('checkpoint restored', async () => {
    const current = await project();
    return current.checkpointRestoreOperationId === restore.operationId && current.checkpointRestoreStatus === 'succeeded';
  });
  await sourceWith('const localRevision = 1;');
  await page.reload();
  await previewHeading('Local Coffee Demo');
  console.log('PASS checkpoint restore and browser reload');

  const original = await context.request.get(new URL(uploaded.url, env.BUMP_LOCAL_API_ORIGIN).href, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(original.status(), 200);
  assert.deepEqual(await original.body(), swatch.buffer);
  const screenshot = await until('saved project screenshot', async () => {
    const response = await context.request.get(`${env.BUMP_LOCAL_API_ORIGIN}/api/projects/${projectId}/screenshot`, { headers: { Authorization: `Bearer ${token}` } });
    return response.ok() ? response : null;
  });
  assert.match(screenshot.headers()['content-type'], /image\//);
  const exported = await context.request.get(`${env.BUMP_LOCAL_API_ORIGIN}/api/project/export/${projectId}`, { headers: { Authorization: `Bearer ${token}` } });
  assert.ok(exported.ok(), `Project export: ${exported.status()}`);
  assert.match(exported.headers()['content-type'], /application\/zip/);
  const zip = await exported.body();
  assert.equal(zip.subarray(0, 2).toString(), 'PK');
  assert.ok(zip.includes(Buffer.from('src/App.tsx')));
  fs.writeFileSync(path.join(localDirectory, 'local-coffee-demo.zip'), zip);
  console.log('PASS attachment upload, saved screenshot, and ZIP source export');

  await page.getByRole('button', { name: 'Publish', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  const subdomain = `local-coffee-${projectId.slice(-8)}`;
  await dialog.getByLabel('Subdomain', { exact: true }).fill(subdomain);
  await dialog.getByRole('button', { name: 'Deploy Now', exact: true }).click();
  await dialog.getByRole('link', { name: 'Open published site', exact: true }).first().waitFor({ timeout: 90_000 });
  const publishedUrl = await dialog.getByRole('link', { name: 'Open published site', exact: true }).first().getAttribute('href');
  assert.equal(new URL(publishedUrl).hostname, `${subdomain}.published.bump.localhost`);
  assert.equal(new URL(publishedUrl).port, new URL(env.BUMP_LOCAL_CONTENT_ORIGIN).port);
  assert.equal(new URL(publishedUrl).pathname, '/');
  const published = await context.newPage();
  await published.goto(publishedUrl);
  await published.getByRole('heading', { name: 'Local Coffee Demo', exact: true }).waitFor();
  await published.getByRole('button', { name: 'Try it · 0', exact: true }).click();
  await published.getByRole('button', { name: 'Try it · 1', exact: true }).waitFor();
  console.log('PASS browser publishing and interactive published application');

  const privatePreviewUrl = new URL(env.BUMP_LOCAL_CONTENT_ORIGIN);
  privatePreviewUrl.hostname = `preview-${projectId}.bump.localhost`;
  assert.equal((await contentFetch(privatePreviewUrl)).status, 401);
  await api(`/projects/${projectId}/publish-visibility`, 'PATCH', { visibility: 'selected', allowedMembers: ['local|editor'] });
  const anonymous = await contentFetch(publishedUrl);
  assert.equal(anonymous.status, 302);
  const ownerDenied = await published.goto(publishedUrl);
  assert.equal(ownerDenied.status(), 403, 'Selected-member publishing requires explicitly selecting the owner too');
  await api(`/projects/${projectId}/publish-visibility`, 'PATCH', { visibility: 'selected', allowedMembers: ['local|editor', 'local|owner'] });
  await published.goto(publishedUrl);
  await published.getByRole('heading', { name: 'Local Coffee Demo', exact: true }).waitFor();
  const viewerContext = await browser.newContext();
  const viewer = await viewerContext.newPage();
  await signIn(viewer, 'viewer');
  const denied = await viewer.goto(publishedUrl);
  assert.equal(denied.status(), 403);
  await viewerContext.close();
  const editorContext = await browser.newContext();
  const editor = await editorContext.newPage();
  await signIn(editor, 'editor');
  await editor.goto(publishedUrl);
  await editor.getByRole('heading', { name: 'Local Coffee Demo', exact: true }).waitFor();
  await editorContext.close();
  await api(`/projects/${projectId}/publish-visibility`, 'PATCH', { visibility: 'public', allowedMembers: [] });
  console.log('PASS private preview and restricted published-site authentication');

  await page.keyboard.press('Escape');
  await page.reload();
  await previewHeading('Local Coffee Demo');
  await page.screenshot({ path: path.join(localDirectory, 'local-acceptance.png'), fullPage: true });
  assert.deepEqual(browserErrors, [], 'Browser runtime errors');
  const final = { createdBy: 'local-acceptance', mode: 'fixture', projectId, aiProjectId: (await project()).aiProjectId, builderUrl: `${origin}/projects/${projectId}/builder`, publishedUrl, checkpoints: [firstCheckpoint, secondCheckpoint], verifiedAt: new Date().toISOString() };
  fs.writeFileSync(resultPath, JSON.stringify(final, null, 2));
  console.log(`PASS fixture infrastructure acceptance (AI quality was not evaluated): ${final.builderUrl}`);
  console.log(`Published fixture: ${publishedUrl}`);
} catch (error) {
  await page.screenshot({ path: path.join(localDirectory, 'local-acceptance-failed.png'), fullPage: true }).catch(() => undefined);
  console.error('Builder state:', (await page.locator('body').innerText().catch(() => '')).slice(-5000));
  throw error;
} finally {
  await browser.close();
}
