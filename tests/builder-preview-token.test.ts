import assert from 'node:assert/strict';
import test from 'node:test';
import { clearBuilderAccessToken } from '../src/lib/api/authenticated-fetch';
import { ProductionBuilderClient } from '../src/lib/builder/server-client';

test('publish event gets an access token before selecting the private preview URL', async (t) => {
  const previousMode = process.env.NEXT_PUBLIC_LOCAL_MODE;
  const previousOrigin = process.env.NEXT_PUBLIC_LOCAL_CONTENT_ORIGIN;
  process.env.NEXT_PUBLIC_LOCAL_MODE = 'true';
  process.env.NEXT_PUBLIC_LOCAL_CONTENT_ORIGIN = 'http://127.0.0.1:3102';
  t.after(() => {
    if (previousMode === undefined) delete process.env.NEXT_PUBLIC_LOCAL_MODE;
    else process.env.NEXT_PUBLIC_LOCAL_MODE = previousMode;
    if (previousOrigin === undefined) delete process.env.NEXT_PUBLIC_LOCAL_CONTENT_ORIGIN;
    else process.env.NEXT_PUBLIC_LOCAL_CONTENT_ORIGIN = previousOrigin;
    clearBuilderAccessToken();
  });
  clearBuilderAccessToken();
  const token = `test.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.signature`;
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    assert.match(String(input), /\/api\/auth\/token\?t=/);
    requests += 1;
    return Response.json({ token });
  });
  // Avoid constructor initialization: this test exercises only the publish
  // event URL, with the same initially empty token cache as a fresh builder.
  const client = Object.create(ProductionBuilderClient.prototype) as any;
  client.projectId = '6ac6f274fffc29b140df5650';
  client.mode = 'web-app';
  client.previewVersion = 0;
  const event = await client.prepareWireEvent({ type: 'internal_preview_updated', success: true });
  const url = new URL(event.url);
  assert.equal(url.hostname, 'preview-6ac6f274fffc29b140df5650.bump.localhost');
  assert.equal(url.searchParams.get('token'), token);
  assert.equal(requests, 1);
});
