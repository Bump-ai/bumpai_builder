import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { localDirectory, localEnvironment } from './local-env.mjs';

// This is a real, billable model acceptance run. It never substitutes model output.
const env = localEnvironment();
assert.equal(env.BUMP_LOCAL_LLM_MODE, 'live', 'Start the local app in live mode');
const health = await (await fetch(`${env.BUMP_LOCAL_API_ORIGIN}/api/internal/health`)).json();
assert.equal(health.localProviderMode, 'live', 'The running API must use the real provider');
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1512, height: 1050 } });
context.setDefaultTimeout(60_000);
context.setDefaultNavigationTimeout(60_000);
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const resultPath = path.join(localDirectory, 'live-e2e-result.json');
const previous = process.argv.includes('--resume') ? JSON.parse(fs.readFileSync(resultPath, 'utf8')) : null;
if (previous) {
  assert.equal(previous.createdBy, 'live-acceptance');
  assert.match(previous.projectId, /^[a-f0-9]{24}$/);
  assert.ok(['generating', 'published'].includes(previous.status), 'Only unfinished live acceptance can be resumed');
}
let projectId;
let token;
let tokenRefreshedAt = 0;
const origin = env.BUMP_LOCAL_APP_ORIGIN;
const prompt = `Build Fieldwork, a polished project management app for a small creative studio.
Use an intentional visual design with a sidebar, excellent typography, spacious cards, an overview dashboard with charts, a Tasks page, and a Team page with avatars. All navigation must work.
The Tasks page must start with these dummy tasks: Launch website, Review onboarding, Update brand kit. Include status and priority badges, assignees, and due dates.
Provide an accessible search input labelled "Search tasks" that filters the task list. An "Add task" button must open a form with a "Task title" label and a "Save task" button. Saving adds the task to the list and persists it in localStorage across reloads. Provide working status changes too.
Use exactly Overview, Tasks, and Team for the navigation labels. Make this feel like a finished product, including useful empty states and responsive layouts. Use local dummy data; no external database is needed for this example.`;

async function api(route, method = 'GET', body) {
  if (Date.now() - tokenRefreshedAt > 5 * 60_000) {
    token = await page.evaluate(async () => (await (await fetch('/api/auth/token')).json()).token);
    assert.ok(token, 'Signed-in browser must be able to refresh its access token');
    tokenRefreshedAt = Date.now();
  }
  const response = await context.request.fetch(`${env.BUMP_LOCAL_API_ORIGIN}/api${route}`, {
    method, headers: { Authorization: `Bearer ${token}` }, data: body, timeout: 90_000,
  });
  assert.ok(response.ok(), `${method} ${route}: ${response.status()} ${(await response.text()).slice(0, 500)}`);
  return response.json();
}

async function until(label, predicate, timeout = 45 * 60_000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { const value = await predicate(); if (value) return value; } catch (error) { last = error; }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new Error(`Timed out: ${label}${last ? ` (${last.message})` : ''}`);
}

async function project() { const result = await api(`/projects/${projectId}`); return result.project || result; }
const preview = () => page.frameLocator('iframe[title="App preview"]');
async function idle() {
  await page.locator('[role="textbox"][aria-label="Message"][contenteditable="true"]').waitFor({ timeout: 45 * 60_000 });
  const current = await project();
  await until('generation finalization', async () => {
    const state = await api(`/project/resume/${current.aiProjectId}?stateOnly=true`);
    return state.isAiActive === false;
  });
}
async function savedPreview() {
  await until('saved preview ready', async () => {
    const src = await page.locator('iframe[title="App preview"]').getAttribute('src');
    return src && new URL(src).hostname === `preview-${projectId}.bump.localhost`;
  }, 180_000);
}
const nav = (frame, name) => frame.getByRole('link', { name, exact: true })
  .or(frame.getByRole('button', { name, exact: true }))
  .or(frame.getByText(name, { exact: true }))
  .first();
async function openTasks(frame) {
  await nav(frame, 'Tasks').click();
  await frame.getByLabel('Search tasks', { exact: true }).waitFor({ timeout: 60_000 });
}

try {
  await page.goto(`${origin}/auth/login`);
  await page.getByLabel('Email', { exact: true }).selectOption('owner@bump.local');
  await page.getByLabel('Password', { exact: true }).fill('BumpLocal123!');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL('**/dashboard');
  await page.getByText('Local Workspace', { exact: true }).first().waitFor();
  await page.locator('[role="textbox"][aria-label="Message"][contenteditable="true"]').waitFor();
  token = await page.evaluate(async () => (await (await fetch('/api/auth/token')).json()).token);
  tokenRefreshedAt = Date.now();
  assert.ok(token);
  console.log('PASS local login; real provider confirmed');

  if (previous) {
    projectId = previous.projectId;
    await page.goto(`${origin}/projects/${projectId}/builder`);
    console.log(`Resuming the existing real generation: ${projectId}`);
  } else {
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(prompt);
    await page.getByRole('button', { name: 'Create App', exact: true }).click();
    await page.waitForURL(/\/projects\/[a-f0-9]{24}\/builder$/, { timeout: 60_000 });
    projectId = page.url().match(/\/projects\/([a-f0-9]{24})\//)[1];
    fs.writeFileSync(resultPath, JSON.stringify({ createdBy: 'live-acceptance', projectId, prompt, status: 'generating' }, null, 2));
    await api(`/projects/${projectId}`, 'PATCH', { name: 'Fieldwork — live local acceptance' });
  }
  let [firstCheckpoint, secondCheckpoint] = previous?.checkpoints || [];
  let publishedUrl = previous?.publishedUrl;
  if (!publishedUrl) {
    await until('real model build', async () => (await project()).hasSuccessfulBuild);
    await idle();
    await savedPreview();
    await openTasks(preview());
    await preview().getByText('Launch website', { exact: true }).first().waitFor();
    const search = preview().getByLabel('Search tasks', { exact: true });
    await search.fill('Review onboarding');
    await preview().getByText('Review onboarding', { exact: true }).first().waitFor();
    assert.equal(await preview().getByText('Launch website', { exact: true }).count(), 0);
    await search.fill('');
    await preview().getByRole('button', { name: 'Add task', exact: true }).first().click();
    await preview().getByLabel(/^Task title/).fill('Local acceptance task');
    await preview().getByRole('button', { name: 'Save task', exact: true }).click();
    await preview().getByText('Local acceptance task', { exact: true }).first().waitFor();
    firstCheckpoint = (await project()).lastCheckpointId;
    assert.ok(firstCheckpoint);
    const source = await api(`/projects/${projectId}/source-bundle`);
    assert.ok(source.files.some(file => /\.(tsx|jsx)$/.test(file.path) && file.content?.includes('Search tasks')));
    assert.ok(!source.files.some(file => file.content?.includes('const localRevision =')), 'Fixture source must never appear');
    await page.screenshot({ path: path.join(localDirectory, 'live-initial-build.png'), fullPage: true });
    await page.reload();
    await savedPreview();
    await openTasks(preview());
    await preview().getByText('Local acceptance task', { exact: true }).first().waitFor();
    await nav(preview(), 'Team').click();
    await preview().getByRole('heading', { name: /team/i }).first().waitFor();
    console.log('PASS real generation, Docker build, search, form, persistence, and page navigation');

    await idle();
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Add a new Activity page to Fieldwork and a sidebar link labelled "Activity". Its page heading must be "Activity log". Show a well-designed chronological feed of the dummy team updates, with avatars and timestamps. Keep all existing Tasks, search, add-task form, and localStorage behavior working.');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await until('follow-up checkpoint', async () => {
      const state = await project();
      return state.hasSuccessfulBuild && state.lastCheckpointId !== firstCheckpoint;
    });
    await idle();
    await savedPreview();
    await nav(preview(), 'Activity').click({ timeout: 180_000 });
    await preview().getByRole('heading', { name: 'Activity log', exact: true }).waitFor();
    secondCheckpoint = (await project()).lastCheckpointId;
    console.log('PASS real follow-up edit and new working Activity page');

    await page.getByRole('button', { name: 'Publish', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Subdomain', { exact: true }).fill(`fieldwork-${projectId.slice(-8)}`);
    await dialog.getByRole('button', { name: 'Deploy Now', exact: true }).click();
    const link = dialog.getByRole('link', { name: 'Open published site', exact: true }).first();
    await link.waitFor({ timeout: 90_000 });
    publishedUrl = await link.getAttribute('href');
    assert.match(new URL(publishedUrl).hostname, /\.published\.bump\.localhost$/);
    const published = await context.newPage();
    published.on('pageerror', error => errors.push(error.message));
    await published.goto(publishedUrl);
    await openTasks(published);
    await published.getByLabel('Search tasks', { exact: true }).fill('Launch website');
    await published.getByText('Launch website', { exact: true }).first().waitFor();
    await nav(published, 'Activity').click();
    await published.getByRole('heading', { name: 'Activity log', exact: true }).waitFor();
    await published.evaluate(() => document.fonts.ready);
    await published.waitForTimeout(1000);
    await published.screenshot({ path: path.join(localDirectory, 'live-published.png'), fullPage: true });
    console.log('PASS published application at an isolated local origin');
    fs.writeFileSync(resultPath, JSON.stringify({ createdBy: 'live-acceptance', projectId, aiProjectId: (await project()).aiProjectId, prompt, checkpoints: [firstCheckpoint, secondCheckpoint], publishedUrl, status: 'published' }, null, 2));
  }

  await page.keyboard.press('Escape');
  const restore = await api(`/projects/${projectId}/checkpoints/${firstCheckpoint}/restore`, 'POST', {});
  await until('checkpoint restoration', async () => {
    const current = await project();
    return current.checkpointRestoreOperationId === restore.operationId && current.checkpointRestoreStatus === 'succeeded';
  }, 180_000);
  await page.reload();
  await savedPreview();
  await until('older checkpoint preview content', async () =>
    await nav(preview(), 'Tasks').count() > 0 &&
    await nav(preview(), 'Activity').count() === 0 &&
    await preview().getByText('Launch website', { exact: true }).count() > 0,
  180_000);
  await openTasks(preview());
  assert.equal(await nav(preview(), 'Activity').count(), 0);
  const restoreLatest = await api(`/projects/${projectId}/checkpoints/${secondCheckpoint}/restore`, 'POST', {});
  await until('latest checkpoint restoration', async () => {
    const current = await project();
    return current.checkpointRestoreOperationId === restoreLatest.operationId && current.checkpointRestoreStatus === 'succeeded';
  }, 180_000);
  await page.reload();
  await savedPreview();
  await nav(preview(), 'Activity').waitFor({ timeout: 180_000 });
  await nav(preview(), 'Activity').click();
  await preview().getByRole('heading', { name: 'Activity log', exact: true }).waitFor();
  await page.screenshot({ path: path.join(localDirectory, 'live-acceptance.png'), fullPage: true });
  assert.deepEqual(errors, [], 'Browser runtime errors');
  const result = { createdBy: 'live-acceptance', projectId, aiProjectId: (await project()).aiProjectId, builderUrl: page.url(), publishedUrl, checkpoints: [firstCheckpoint, secondCheckpoint], prompt, verifiedAt: new Date().toISOString(), status: 'passed' };
  fs.writeFileSync(resultPath, JSON.stringify(result, null, 2));
  console.log(`PASS checkpoint restore; live acceptance: ${result.builderUrl}`);
} catch (error) {
  await page.screenshot({ path: path.join(localDirectory, 'live-acceptance-failed.png'), fullPage: true }).catch(() => {});
  console.error('Builder state:', (await page.locator('body').innerText().catch(() => '')).slice(-6000));
  throw error;
} finally {
  await browser.close();
}
