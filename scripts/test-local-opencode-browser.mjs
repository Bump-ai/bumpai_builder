import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { chromium } from 'playwright';
import { localDirectory, localEnvironment } from './local-env.mjs';

const env = localEnvironment();
assert.equal(env.BUMP_LOCAL_LLM_MODE, 'live');
const health = await (await fetch(`${env.BUMP_LOCAL_API_ORIGIN}/api/internal/health`)).json();
assert.equal(health.localProviderMode, 'live');
const keyFile = process.env.BUMP_TEST_OPENCODE_ENV_FILE;
assert.ok(keyFile, 'Set BUMP_TEST_OPENCODE_ENV_FILE to the private env file containing OPENCODE_API_KEY');
const secret = dotenv.parse(fs.readFileSync(keyFile)).OPENCODE_API_KEY?.trim();
assert.ok(secret, 'OPENCODE_API_KEY is missing from the private env file');
const resultPath = path.join(localDirectory, 'opencode-live-result.json');
const previous = process.argv.includes('--resume') && fs.existsSync(resultPath)
  ? JSON.parse(fs.readFileSync(resultPath, 'utf8')) : null;
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1512, height: 1050 } });
context.setDefaultTimeout(60_000);
const page = await context.newPage();
const previewResponses = [];
page.on('response', response => {
  try {
    const url = new URL(response.url());
    if (url.hostname.startsWith('preview-') && url.hostname.endsWith('.bump.localhost') &&
        response.request().resourceType() === 'document') previewResponses.push(response.status());
  } catch { /* Ignore non-URL browser responses. */ }
});
let projectId;
let token;
let tokenTime = 0;

async function api(route) {
  if (!token || Date.now() - tokenTime > 5 * 60_000) {
    token = await page.evaluate(async () => (await (await fetch('/api/auth/token')).json()).token);
    assert.ok(token);
    tokenTime = Date.now();
  }
  let response;
  try {
    response = await context.request.get(`${env.BUMP_LOCAL_API_ORIGIN}/api${route}`, {
      headers: { Authorization: `Bearer ${token}` }, timeout: 15_000,
    });
  } catch { throw new Error(`GET ${route} could not reach the local API`); }
  assert.equal(response.status(), 200, `GET ${route} returned ${response.status()}`);
  return response.json();
}

class GenerationStopped extends Error {}
async function until(label, check, timeout = 25 * 60_000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try { const result = await check(); if (result) return result; }
    catch (error) {
      if (error instanceof GenerationStopped) throw error;
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  throw new Error(`${label} timed out${lastError ? `: ${lastError.message}` : ''}`);
}

try {
  await page.goto(`${env.BUMP_LOCAL_APP_ORIGIN}/auth/login`);
  await page.getByLabel('Email', { exact: true }).selectOption('owner@bump.local');
  await page.getByLabel('Password', { exact: true }).fill('BumpLocal123!');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL('**/dashboard');
  token = await page.evaluate(async () => (await (await fetch('/api/auth/token')).json()).token);
  tokenTime = Date.now();
  assert.ok(token);

  if (previous?.projectId) {
    projectId = previous.projectId;
    await page.goto(`${env.BUMP_LOCAL_APP_ORIGIN}/projects/${projectId}/builder`);
    console.log(`Resuming GPT 5.6 Luna project ${projectId}`);
  } else {
    const brokerKeysUrl = `http://127.0.0.1:${env.BUMP_LOCAL_BROKER_PORT || 3110}/api/api-key/keys`;
    const existingResponse = await context.request.get(brokerKeysUrl, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(existingResponse.status(), 200);
    const existingKeys = (await existingResponse.json()).keys || [];
    let credentialId = existingKeys.find(key => key.provider === 'opencode' && key.label === 'Local OpenCode acceptance')?.id;
    if (!credentialId) {
      const response = await context.request.post(brokerKeysUrl, {
        headers: { Authorization: `Bearer ${token}` },
        data: { provider: 'opencode', label: 'Local OpenCode acceptance', key: secret },
      });
      assert.equal(response.status(), 201, `Saving local OpenCode credential returned ${response.status()}`);
      credentialId = (await response.json()).key?.id;
    }
    assert.match(credentialId, /^[a-f0-9]{24}$/);
    await page.evaluate(id => {
      localStorage.setItem('bumpai_model', 'gpt-5.6-luna');
      localStorage.setItem('bumpai_key', id);
      localStorage.setItem('bumpai_mode', 'build');
    }, credentialId);
    await page.reload();
    await page.locator('[role="textbox"][aria-label="Message"][contenteditable="true"]').waitFor();
    await page.waitForFunction(() => localStorage.getItem('bumpai_model') === 'gpt-5.6-luna' && Boolean(localStorage.getItem('bumpai_key')));
    const activeKeyId = await page.evaluate(() => localStorage.getItem('bumpai_key'));
    assert.ok(existingKeys.some(key => key.id === activeKeyId && key.provider === 'opencode') || activeKeyId === credentialId,
      'The selected credential must belong to the OpenCode provider');
    await page.locator('[role="textbox"][aria-label="Message"][contenteditable="true"]').fill(
      'Build an elegant online chair store with six chair products, product details, a working cart with quantity controls, and a responsive layout. Use local sample data and no payment processing. Make it look like a finished shop.'
    );
    await page.getByRole('button', { name: 'Create App', exact: true }).click();
    await page.waitForURL(/\/projects\/[a-f0-9]{24}\/builder$/, { timeout: 60_000 });
    projectId = page.url().match(/\/projects\/([a-f0-9]{24})\//)[1];
    const initial = (await api(`/projects/${projectId}`)).project;
    fs.writeFileSync(resultPath, JSON.stringify({ projectId, initialCheckpointId: initial.lastCheckpointId, status: 'generating' }, null, 2));
    console.log(`GPT 5.6 Luna request accepted for project ${projectId}`);
  }

  const baseline = previous ? previous.initialCheckpointId : (await api(`/projects/${projectId}`)).project?.lastCheckpointId;
  let sawActiveGeneration = Boolean(previous);
  const built = await until('real OpenCode build', async () => {
    const result = await api(`/projects/${projectId}`);
    const project = result.project || result;
    assert.equal(project.lastGenerationModel, 'gpt-5.6-luna');
    if (project.hasSuccessfulBuild && project.lastCheckpointId !== baseline) return project;
    const state = await api(`/project/resume/${project.aiProjectId}?stateOnly=true`);
    if (state.isAiActive) sawActiveGeneration = true;
    else if (sawActiveGeneration) throw new GenerationStopped(
      'The OpenCode request ended without a saved build. Check the builder error for a provider limit or build failure.'
    );
    return null;
  });
  assert.equal(built.lastGenerationProviderMode, 'byok');
  await until('generation finalization', async () => {
    const result = await api(`/project/resume/${built.aiProjectId}?stateOnly=true`);
    return result.isAiActive === false;
  });
  await until('preview URL', async () => {
    const src = await page.locator('iframe[title="App preview"]').getAttribute('src');
    return src && new URL(src).hostname === `preview-${projectId}.bump.localhost`;
  }, 180_000);
  const frame = page.frameLocator('iframe[title="App preview"]');
  await until('first preview content', async () => {
    const body = await frame.locator('body').innerText({ timeout: 5000 });
    return /chair|cart|shop/i.test(body) && !body.includes('Your idea is ready to explore.');
  }, 180_000);
  assert.ok(previewResponses.includes(200), `Preview document responses: ${previewResponses.join(',')}`);
  await page.screenshot({ path: path.join(localDirectory, 'opencode-live-first-preview.png'), fullPage: true });
  await page.reload();
  await until('preview after reload', async () => /chair|cart|shop/i.test(await page.frameLocator('iframe[title="App preview"]').locator('body').innerText({ timeout: 5000 })), 180_000);
  fs.writeFileSync(resultPath, JSON.stringify({ projectId, initialCheckpointId: baseline, checkpointId: built.lastCheckpointId, previewResponses, status: 'passed', verifiedAt: new Date().toISOString() }, null, 2));
  console.log(`PASS real GPT 5.6 Luna generation, build, first preview, and reload for ${projectId}`);
} catch (error) {
  console.error(`OpenCode acceptance stopped: ${error.message}`);
  throw error;
} finally {
  await browser.close();
}
