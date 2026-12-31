import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { localEnvironment } from './local-env.mjs';

const env = localEnvironment();
const origin = env.BUMP_LOCAL_APP_ORIGIN;
const apiOrigin = env.BUMP_LOCAL_API_ORIGIN;
const health = await (await fetch(apiOrigin + '/api/internal/health')).json();
assert.equal(health.localProviderMode, 'fixture', 'Start the local Builder in fixture mode first.');
const browser = await chromium.launch({ headless: true, channel: process.env.BUMP_TEST_BROWSER_CHANNEL || undefined });
const owner = await browser.newContext({ viewport: { width: 1460, height: 1000 } });
const page = await owner.newPage();
page.setDefaultTimeout(30_000);
let frameNavigations = 0;
page.on('framenavigated', frame => { if (frame !== page.mainFrame()) frameNavigations++; });
const guest = await browser.newContext({ viewport: { width: 1200, height: 900 } });
const guestPage = await guest.newPage();
let token;
let projectId;

async function api(route, method = 'GET', data, headers = { Authorization: 'Bearer ' + token }) {
  return owner.request.fetch(apiOrigin + '/api' + route, { method, data, headers, timeout: 60_000 });
}
async function ok(response) {
  assert.ok(response.ok(), response.status() + ' ' + (response.ok() ? '' : (await response.text()).slice(0, 450)));
  return response.json();
}
async function waitForNotification(projectId, predicate) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const { notifications } = await ok(await api('/inbox/preview-comments'));
    const found = notifications.find(item => item.projectId === projectId && predicate(item));
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.fail('Expected preview comment inbox notification was not found');
}
const toolbar = page.getByRole('toolbar', { name: 'Preview interactions' });
const preview = page.frameLocator('iframe[title="App preview"]');
const composer = page.getByRole('textbox', { name: 'Message', exact: true });
const activeBuild = page.getByRole('button', { name: 'Stop generating', exact: true });
const title = 'Preview Feedback Demo';
const copy = 'Your idea is ready to explore. Start with one small action and make it your own.';
const newCopy = 'Guest feedback is ready to review.';

try {
  await page.goto(origin + '/auth/login');
  await page.getByLabel('Email', { exact: true }).selectOption('owner@bump.local');
  await page.getByLabel('Password', { exact: true }).fill('BumpLocal123!');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL('**/dashboard');
  await page.getByText('Local Workspace', { exact: true }).first().waitFor();
  await page.locator('[aria-label="Message"][contenteditable="true"]').waitFor();
  token = await page.evaluate(async () => (await (await fetch('/api/auth/token')).json()).token);
  assert.ok(token);
  await composer.fill('Create a blue app called "' + title + '"');
  await page.getByRole('button', { name: 'Create App', exact: true }).click();
  await page.waitForURL(/\/projects\/[a-f0-9]{24}\/builder$/, { timeout: 90_000 });
  projectId = new URL(page.url()).pathname.split('/')[2];
  await ok(await api('/projects/' + projectId, 'PATCH', { name: title }));
  console.log('Fixture project:', projectId);
  await preview.getByRole('heading', { name: title, exact: true }).waitFor({ timeout: 180_000 });
  await page.getByText('Your app is ready. The source was updated and the real build and runtime checks passed.', { exact: true }).waitFor({ timeout: 180_000 });
  await activeBuild.waitFor({ state: 'hidden', timeout: 180_000 });
  const select = toolbar.getByRole('button', { name: 'Select elements' });
  await select.waitFor();
  assert.deepEqual(await toolbar.evaluate(node => [node.offsetWidth, node.offsetHeight]), [148, 40]);
  const options = toolbar.getByRole('button', { name: 'Toolbar options' });
  const minimize = toolbar.getByRole('button', { name: 'Minimize toolbar' });
  await options.waitFor({ state: 'hidden' });
  await select.hover();
  await options.waitFor();
  const selectBox = await select.boundingBox();
  const optionsBox = await options.boundingBox();
  const minimizeBox = await minimize.boundingBox();
  assert.deepEqual([selectBox.width, selectBox.height], [32, 32]);
  assert.deepEqual([optionsBox.width, optionsBox.height, minimizeBox.width, minimizeBox.height], [32, 32, 32, 32]);
  assert.ok(selectBox.y === optionsBox.y && optionsBox.y === minimizeBox.y && selectBox.x < optionsBox.x && optionsBox.x < minimizeBox.x);
  await options.click();
  await page.getByRole('menuitemradio', { name: 'Minimize', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await minimize.click();
  await page.getByRole('button', { name: 'Show preview toolbar' }).click();
  console.log('PASS toolbar matches the reference dimensions and reveals working controls on the right');

  for (let attempt = 0, reloads = 0; attempt < 6;) {
    const before = frameNavigations;
    await toolbar.getByRole('button', { name: 'Select elements' }).click();
    await preview.getByRole('heading', { name: title, exact: true }).click();
    await preview.getByText('Built with Bump', { exact: true }).click({ modifiers: ['Control'] });
    try {
      await toolbar.getByText('2 selections', { exact: true }).waitFor({ timeout: 5000 });
    } catch (error) {
      // A cold Vite runner may reload while optimizing dependencies. Retry only
      // when the fixture iframe actually navigated during this attempt.
      if (frameNavigations === before || ++reloads > 3) throw error;
      const exit = toolbar.getByRole('button', { name: 'Exit visual editor' });
      if (await exit.isVisible()) await exit.click();
      const active = toolbar.getByRole('button', { name: 'Select elements', pressed: true });
      if (await active.isVisible()) await active.click();
      attempt = 0;
      continue;
    }
    await toolbar.getByRole('button', { name: 'Exit visual editor' }).click();
    attempt++;
  }
  console.log('PASS six consecutive rapid multi-selections in a real live runner');

  const contextPills = page.getByRole('list', { name: 'Preview context' });
  const stagedHeading = title + ' Draft';
  await toolbar.getByRole('button', { name: 'Edit text inline' }).click();
  await preview.getByRole('heading', { name: title, exact: true }).click();
  await page.keyboard.type(stagedHeading);
  await page.keyboard.press('Tab');
  await preview.getByRole('heading', { name: stagedHeading, exact: true }).waitFor();
  await toolbar.getByText('1 text change', { exact: true }).waitFor();
  await preview.getByText(copy, { exact: true }).click();
  await page.keyboard.type(newCopy);
  await page.keyboard.press('Tab');
  await toolbar.getByText('2 text changes', { exact: true }).waitFor();
  await contextPills.getByRole('button', { name: 'Remove selected h1' }).click();
  await contextPills.getByRole('button', { name: 'Remove selected h1' }).waitFor({ state: 'hidden' });
  await toolbar.getByText('2 text changes', { exact: true }).waitFor();
  await toolbar.getByRole('button', { name: 'Clear', exact: true }).click();
  await preview.getByRole('heading', { name: title, exact: true }).waitFor();
  await preview.getByText(copy, { exact: true }).waitFor();
  await contextPills.waitFor({ state: 'hidden' });
  console.log('PASS staged preview updates, chat reference removal, and clearing the draft');

  await composer.fill('Make the app green');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await activeBuild.waitFor();
  await composer.fill('Make the app purple');
  await page.getByRole('button', { name: 'Queue message', exact: true }).click();
  await page.getByRole('list', { name: 'Edit queue' }).getByText('Make the app purple', { exact: true }).waitFor();
  await preview.getByText('Make the app purple', { exact: true }).waitFor({ timeout: 180_000 });
  await activeBuild.waitFor({ state: 'hidden', timeout: 180_000 });

  await composer.fill('Make the app blue');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await activeBuild.waitFor();
  await toolbar.getByRole('button', { name: 'Edit text inline' }).click();
  await preview.getByText(copy, { exact: true }).click();
  await page.keyboard.type(newCopy);
  await toolbar.getByRole('button', { name: 'Send', exact: true }).click();
  await preview.getByText(newCopy, { exact: true }).waitFor({ timeout: 180_000 });
  await page.getByRole('list', { name: 'Edit queue' }).waitFor({ state: 'hidden', timeout: 180_000 });
  console.log('PASS queued chat and inline edits run after the active build');

  const saved = await ok(await api('/projects/' + projectId + '/files/read', 'POST', { path: 'src/App.tsx' }));
  const before = saved.content ?? saved.data?.content;
  assert.ok(before?.includes(newCopy));
  const svg = '<svg aria-label="Snapshot test artwork" width="72" height="36" viewBox="0 0 72 36"><rect width="72" height="36" fill="#ff00ed"/></svg>';
  const content = before.replace('<h1 style=', svg + '<h1 style=');
  assert.notEqual(content, before, 'Expected the fixture heading to accept the test SVG');
  await ok(await api('/projects/' + projectId + '/files/save', 'POST', { path: 'src/App.tsx', content, expectedContent: before }));
  await page.getByRole('button', { name: 'Refresh preview', exact: true }).click();
  await preview.locator('svg[aria-label="Snapshot test artwork"]').waitFor();
  await page.keyboard.press('Escape');
  await toolbar.getByRole('button', { name: 'Add a comment', exact: true }).click();
  await preview.getByRole('heading', { name: title, exact: true }).click();
  const image = page.getByRole('img', { name: 'Snapshot of the preview' });
  await image.waitFor();
  const magenta = await image.evaluate(async node => {
    await node.decode();
    const canvas = document.createElement('canvas');
    canvas.width = node.naturalWidth; canvas.height = node.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(node, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let colored = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] > 200 && data[i+1] < 60 && data[i+2] > 170) colored++;
    return colored;
  });
  assert.ok(magenta > 200, 'Inline SVG must be present in the captured pixels');
  await page.getByRole('button', { name: 'Cancel new comment' }).click();
  console.log('PASS comment screenshot includes SVG pixels from the live preview');

  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await page.getByRole('button', { name: 'Share a preview link', exact: true }).click();
  await page.getByRole('textbox', { name: 'Link name (optional)' }).fill('Local reviewer link');
  await page.getByRole('button', { name: 'Create preview link', exact: true }).click();
  const shareUrl = await page.getByRole('textbox', { name: 'New preview link', exact: true }).inputValue();
  const shareToken = new URL(shareUrl).hash.slice(1);
  assert.ok(shareToken);
  await guestPage.goto(shareUrl);
  const shared = guestPage.frameLocator('iframe[title="App preview"]');
  await shared.getByRole('heading', { name: title, exact: true }).waitFor({ timeout: 120_000 });
  await guestPage.getByRole('button', { name: 'Add a comment', exact: true }).click();
  await shared.getByRole('heading', { name: title, exact: true }).click();
  const note = 'Guest feedback from the local test';
  await guestPage.getByRole('textbox', { name: 'Add a comment', exact: true }).fill(note);
  await guestPage.getByRole('button', { name: 'Post comment', exact: true }).click();
  await guestPage.getByRole('region', { name: 'Comment thread' }).getByText(note, { exact: true }).waitFor();

  const notification = await waitForNotification(projectId, item => item.kind === 'comment');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Open account menu' }).click();
  await page.getByRole('menuitem', { name: /^Inbox/ }).click();
  await page.locator(`a[href="/projects/${projectId}/builder?comment=${notification.threadId}"]`).click();
  await page.getByRole('region', { name: 'Comment thread' }).getByText(note, { exact: true }).waitFor();
  await waitForNotification(projectId, item => item.id === notification.id && item.readAt);
  console.log('PASS anonymous pinned comments and owner inbox deep link');

  const another = (await ok(await api('/projects/' + projectId + '/share/preview-token', 'POST', { allowComments: true }))).data;
  const guestHeaders = { Authorization: 'Preview ' + another.token, 'X-Preview-Guest': randomUUID() };
  assert.equal((await ok(await api('/preview-share/comments', 'GET', undefined, guestHeaders))).comments.length, 0);
  assert.equal((await api('/preview-share/comments/' + notification.threadId, 'GET', undefined, guestHeaders)).status(), 404);
  const shares = (await ok(await api('/projects/' + projectId + '/share/access'))).data.previewTokens;
  const created = shares.find(item => item.name === 'Local reviewer link');
  const ownHeaders = { Authorization: 'Preview ' + shareToken, 'X-Preview-Guest': randomUUID() };
  await ok(await api('/projects/' + projectId + '/share/preview-tokens/' + created.tokenId, 'PATCH', { allowComments: false }));
  assert.equal((await api('/preview-share/comments', 'GET', undefined, ownHeaders)).status(), 403);
  await ok(await api('/projects/' + projectId + '/share/preview-tokens/' + created.tokenId, 'DELETE'));
  assert.equal((await api('/preview-share/session', 'GET', undefined, ownHeaders)).status(), 401);
  console.log('PASS link scoping, comment toggle, and immediate token revocation');

  const savedHeading = title + ' Complete';
  const savedCopy = 'The visual edit was saved.';
  await toolbar.getByRole('button', { name: 'Edit text inline' }).click();
  await preview.getByRole('heading', { name: title, exact: true }).click({ position: { x: 24, y: 18 } });
  await page.keyboard.type(savedHeading);
  await page.keyboard.press('Tab');
  await preview.getByText(newCopy, { exact: true }).click();
  await page.keyboard.type(savedCopy);
  await page.keyboard.press('Tab');
  await toolbar.getByText('2 text changes', { exact: true }).waitFor();
  await toolbar.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Fast Visual Edit', { exact: true }).last().waitFor();
  const summary = page.getByText(`Changed "${title}" to "${savedHeading}" in "src/App.tsx".`, { exact: true });
  await summary.waitFor();
  assert.equal(await page.getByText('Visual edit', { exact: true }).count(), 2);
  await page.reload();
  await summary.waitFor();
  assert.equal(await page.getByText('Visual edit', { exact: true }).count(), 2);
  await preview.getByRole('heading', { name: savedHeading, exact: true }).waitFor({ timeout: 120_000 });
  await preview.getByText(savedCopy, { exact: true }).waitFor();
  console.log('PASS a multi-edit send writes source and persists both labeled chat messages');

  const savedEditCard = page.getByText('Fast Visual Edit', { exact: true }).last().locator('xpath=ancestor::section[1]');
  await savedEditCard.getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('region', { name: 'Run details' });
  await details.getByRole('button', { name: 'Edited src/App.tsx', exact: true }).click();
  await details.getByText(new RegExp(savedHeading)).first().waitFor();
  await page.getByRole('button', { name: 'Back to latest', exact: true }).click();
  await savedEditCard.getByRole('button', { name: 'Preview', exact: true }).click();
  const savedVersion = page.frameLocator('iframe[title="Saved run preview"]');
  await savedVersion.getByRole('heading', { name: savedHeading, exact: true }).waitFor({ timeout: 60_000 });
  await savedVersion.getByText(savedCopy, { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Back to latest', exact: true }).click();
  const earlierCard = page.getByText('Fast Visual Edit', { exact: true }).first().locator('xpath=ancestor::section[1]');
  await earlierCard.getByRole('button', { name: 'Preview', exact: true }).click();
  await savedVersion.getByRole('heading', { name: title, exact: true }).waitFor({ timeout: 60_000 });
  await savedVersion.getByText(newCopy, { exact: true }).waitFor();
  console.log('PASS Fast Visual Edit card opens the source diff and the saved version of the preview');
} finally {
  await browser.close();
}
