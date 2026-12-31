import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import sharp from 'sharp';
import { renderSourceScreenshots } from '../server/services/website-import/source-screenshots.ts';
import runner from '../server/agent/inspect-preview.js';

// Run with node --import tsx scripts/test-website-inspection.mjs.
// This test uses real Chromium and a loopback trap; it needs no public site.
let requests = 0;
const trap = createServer((_request, response) => { requests++; response.end('Unexpected browser request'); });
trap.listen(0, '127.0.0.1');
await once(trap, 'listening');
try {
  const url = 'https://source-fixture.invalid/approved';
  const target = `http://127.0.0.1:${trap.address().port}/unexpected`;
  const html = `<!doctype html><html><head>
    <meta http-equiv="refresh" content="0;url=${target}">
    <link rel="stylesheet" href="/approved.css"></head>
    <body><h1>Approved source content</h1><img src="${target}">
    <script>document.body.style.background = 'red'; fetch('${target}', {method:'POST'})</script>
    </body></html>`;
  const resources = new Map([['https://source-fixture.invalid/approved.css', {
    type: 'text/css', body: Buffer.from('body {background: rgb(40, 163, 75)}'),
  }]]);
  const shots = (await renderSourceScreenshots([{ url, html }], resources, AbortSignal.timeout(20_000))).get(url);
  assert.deepEqual(shots?.map(shot => shot.viewport), ['desktop', 'mobile']);
  for (const shot of shots) {
    const image = sharp(Buffer.from(shot.jpeg, 'base64'));
    const { width, height } = await image.metadata();
    assert.deepEqual([width, height], shot.viewport === 'desktop' ? [1280, 800] : [390, 844]);
    const rgb = await image.extract({ left: 200, top: 200, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
    assert.ok(rgb[0] < 55 && rgb[1] > 145 && rgb[2] > 60 && rgb[2] < 90, 'Only the approved CSS controls the rendered background');
  }
  assert.equal(requests, 0);
  for (const path of ['https://example.com/', '//127.0.0.1/', '/a/../b', '/_agent', '/path?url=external']) {
    assert.equal(runner.validInspection({ path, viewport: 'desktop' }), false);
  }
  console.log('PASS actual desktop/mobile source pixels, offline resource replay, no loopback requests, and local-route validation.');
} finally { await new Promise(resolve => trap.close(resolve)); }
