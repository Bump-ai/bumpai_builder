const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { chromium } = createRequire('/agent/package.json')('playwright');
const checks = [];
async function api(route, body = {}, signal = AbortSignal.timeout(330000)) {
  const response = await fetch('http://127.0.0.1:3000/_agent/' + route, { method: 'POST', headers: { 'content-type': 'application/json', 'x-agent-secret': process.env.AGENT_SECRET }, body: JSON.stringify(body), signal });
  return { status: response.status, body: await response.json() };
}
async function run() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch('http://127.0.0.1:3000/@vite/client')).ok) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  const original = (await api('fs/read', { path: 'src/App.tsx' })).body.content;
  let content = 'export default function App() { return <main>Live draft acceptance: first version</main>; }\n';
  assert.equal((await api('fs/save', { path: 'src/App.tsx', expectedContent: original, content })).status, 200);
  const started = Date.now();
  const build = await api('build/verify');
  assert.equal(build.body.success, true, build.body.output);
  checks.push({ name: 'initial full typecheck/build', passed: true, ms: Date.now() - started });
  const publish = await api('build/publish');
  assert.equal(publish.body.success, true, publish.body.output);
  assert.equal(publish.body.reused, true, 'reuse the already verified artifact rather than bundling twice');
  checks.push({ name: 'static artifact reuses verified build', passed: true });
  const buildMtime = fs.statSync('/app/dist/index.html').mtimeMs;
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    const hot = [];
    page.on('console', message => { if (message.text().includes('[vite]')) hot.push(message.text()); });
    await page.goto('http://127.0.0.1:3000');
    await page.getByText('Live draft acceptance: first version').waitFor();
    let navigations = 0;
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    const updated = content.replace('first version', 'edited without rebuild');
    assert.equal((await api('fs/save', { path: 'src/App.tsx', expectedContent: content, content: updated })).status, 200);
    content = updated;
    await page.getByText('Live draft acceptance: edited without rebuild').waitFor();
    const liveStarted = Date.now();
    const live = (await api('build/live')).body;
    assert.equal(live.success, true, JSON.stringify(live));
    assert.equal(live.fullBuildRequired, false);
    assert.equal(fs.statSync('/app/dist/index.html').mtimeMs, buildMtime);
    assert.equal(navigations, 0, 'HMR must not navigate the iframe');
    checks.push({ name: 'manual source save reaches real Chromium through HMR without build/navigation', passed: true, checkMs: Date.now() - liveStarted });
    assert.equal((await api('fs/save', { path: 'src/App.tsx', expectedContent: original, content: 'stale save' })).status, 409);
    checks.push({ name: 'stale save rejected', passed: true });
    const broken = 'export default function App() { return <main>broken;';
    assert.equal((await api('fs/save', { path: 'src/App.tsx', expectedContent: content, content: broken })).status, 200);
    const error = (await api('build/live')).body;
    assert.equal(error.success, false);
    assert.match(error.errors.join('\n'), /App.tsx/);
    assert.equal((await api('fs/save', { path: 'src/App.tsx', expectedContent: broken, content })).status, 200);
    assert.equal((await api('build/live')).body.success, true);
    await page.getByText('Live draft acceptance: edited without rebuild').waitFor();
    checks.push({ name: 'syntax break detected and HMR recovers after repair', passed: true });
    const missing = 'import Missing from "./missing-module"; export default function App() { return <Missing />; }';
    await api('fs/save', { path: 'src/App.tsx', expectedContent: content, content: missing });
    const importError = (await api('build/live')).body;
    assert.equal(importError.success, false);
    assert.match(importError.errors.join('\n'), /missing-module/);
    await api('fs/save', { path: 'src/App.tsx', expectedContent: missing, content });
    checks.push({ name: 'real Vite missing-import error detected', passed: true });
    const wrongType = 'const label: number = "type error"; export default function App() { return <main>{label}</main>; }';
    await api('fs/save', { path: 'src/App.tsx', expectedContent: content, content: wrongType });
    const typed = (await api('build/publish')).body;
    assert.equal(typed.success, false);
    assert.match(typed.output, /TS2322/);
    await api('fs/save', { path: 'src/App.tsx', expectedContent: wrongType, content });
    checks.push({ name: 'static build rejects type errors instead of publishing them', passed: true });
    const manifest = fs.readFileSync('/app/package.json', 'utf8');
    const slower = JSON.parse(manifest);
    slower.scripts.build = 'node -e "setTimeout(() => {}, 30000)" && vite build';
    await api('fs/save', { path: 'package.json', expectedContent: manifest, content: JSON.stringify(slower) });
    const abort = new AbortController();
    const slowBuild = api('build/verify', {}, abort.signal);
    setTimeout(() => abort.abort(), 500);
    await assert.rejects(slowBuild, /abort/i);
    await new Promise(resolve => setTimeout(resolve, 600));
    await api('fs/save', { path: 'package.json', expectedContent: JSON.stringify(slower), content: manifest });
    const resumed = await api('build/verify');
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.success, true, resumed.body.output);
    await page.getByText('Live draft acceptance: edited without rebuild').waitFor();
    checks.push({ name: 'cancelled long build exits promptly and leaves Vite usable', passed: true });
    const shellAbort = new AbortController();
    const command = api('exec', { command: 'sleep 2 && echo late-write > .bumpai/cancelled-command.txt' }, shellAbort.signal);
    setTimeout(() => shellAbort.abort(), 100);
    await assert.rejects(command, /abort/i);
    await new Promise(resolve => setTimeout(resolve, 2200));
    assert.equal(fs.existsSync('/app/.bumpai/cancelled-command.txt'), false);
    checks.push({ name: 'cancelled shell cannot write source later', passed: true });
    console.log(JSON.stringify({ platform: process.platform, architecture: process.arch, node: process.version, checks, viteMessages: hot.filter(text => /connected|hot updated/.test(text)).slice(-8) }, null, 2));
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
