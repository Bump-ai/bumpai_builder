import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable, Writable } from 'node:stream';
import type { Request, Response as ExpressResponse } from 'express';
import { openCodeRequestHeaders } from '../services/OpenCodeRequestHeaders.js';
import { createCredentialSession } from '../services/credentials/CredentialSessionService.js';
import { CredentialService } from '../services/credentials/CredentialService.js';
import { generatePlan } from '../services/PlanningService.js';

test('OpenCode routing identity is stable and isolates owners and projects without exposing their IDs', () => {
  const first = openCodeRequestHeaders('project-1', 'auth0|owner-1');
  assert.deepEqual(openCodeRequestHeaders('project-1', 'auth0|owner-1'), first);
  assert.notEqual(openCodeRequestHeaders('project-2', 'auth0|owner-1')['x-opencode-session'], first['x-opencode-session']);
  assert.notEqual(openCodeRequestHeaders('project-1', 'auth0|owner-2')['x-opencode-session'], first['x-opencode-session']);
  assert.match(first['x-opencode-session'], /^bumpai-[a-f0-9]{64}$/);
  assert.equal(first['user-agent'], 'bumpai-coding-agent/1.0');
  assert.notEqual(openCodeRequestHeaders()['x-opencode-session'], openCodeRequestHeaders()['x-opencode-session']);
});

test('broker sends authenticated session headers on every OpenCode protocol and retains streamed responses', async (t) => {
  process.env.CREDENTIAL_BROKER_SESSION_SECRET = 'test-session-secret-that-is-at-least-thirty-two-characters';
  process.env.CREDENTIAL_KMS_KEY_NAME = 'projects/test/locations/global/keyRings/test/cryptoKeys/test';
  const { proxyProviderRequest } = await import('../services/credentials/ProviderProxy.js');
  process.env.BUMP_LOCAL_LLM_MODE = 'live';
  const outgoing: Array<{ url: string; headers: Headers; body: string }> = [];
  t.mock.method(CredentialService.prototype, 'decryptOwned', async () => 'sk-test-provider-secret');
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    outgoing.push({ url, headers: new Headers(init.headers), body: Buffer.from(init.body as Uint8Array).toString() });
    return new Response('data: {"ok":true}\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });

  async function invoke(provider: string, adapter: string, path: string, projectId = 'project-1', userId = 'owner-1') {
    const token = createCredentialSession({
      sub: userId, projectId, provider: provider as 'opencode',
      credentialId: `credential-${outgoing.length}`, modelId: `model-${outgoing.length}`, requestId: `request-${outgoing.length}`,
    });
    const body = '{"model":"test","stream":true}';
    const req = Object.assign(Readable.from([Buffer.from(body)]), {
      params: { provider, adapter }, method: 'POST', url: path,
      header(name: string) {
        return ({ authorization: `Bearer ${token}`, 'content-type': 'application/json',
          'anthropic-version': '2023-06-01', 'anthropic-beta': 'test-beta',
          'x-opencode-session': 'caller-spoofed-session', 'user-agent': 'generic-sdk/1.0',
        } as Record<string, string>)[name];
      },
    });
    let status = 0;
    let content = '';
    const responseHeaders = new Map<string, string>();
    const res = Object.assign(new Writable({ write(chunk, _encoding, callback) { content += chunk.toString(); callback(); } }), {
      headersSent: false,
      status(value: number) { status = value; return this; },
      setHeader(name: string, value: string) { responseHeaders.set(name.toLowerCase(), value); },
      json(value: unknown) { content = JSON.stringify(value); return this; },
    });
    await proxyProviderRequest(req as unknown as Request, res as unknown as ExpressResponse);
    assert.equal(status, 200);
    assert.equal(content, 'data: {"ok":true}\n\n');
    assert.equal(responseHeaders.get('content-type'), 'text/event-stream');
    assert.equal(responseHeaders.get('cache-control'), 'no-store');
    assert.equal(outgoing.at(-1)?.body, body);
  }

  await invoke('opencode', 'openai', '/chat/completions');
  await invoke('opencode', 'openai', '/responses');
  await invoke('opencode', 'anthropic', '/v1/messages');
  const expected = openCodeRequestHeaders('project-1', 'owner-1');
  for (const request of outgoing) {
    assert.equal(request.headers.get('x-opencode-session'), expected['x-opencode-session']);
    assert.equal(request.headers.get('user-agent'), expected['user-agent']);
  }
  assert.equal(outgoing[0].headers.get('authorization'), 'Bearer sk-test-provider-secret');
  assert.equal(outgoing[2].headers.get('x-api-key'), 'sk-test-provider-secret');
  assert.equal(outgoing[2].headers.get('authorization'), null);
  assert.equal(outgoing[2].headers.get('anthropic-version'), '2023-06-01');
  assert.equal(outgoing[2].headers.get('anthropic-beta'), 'test-beta');
  assert.deepEqual(outgoing.map(({ url }) => url), [
    'https://opencode.ai/zen/go/v1/chat/completions',
    'https://opencode.ai/zen/go/v1/responses',
    'https://opencode.ai/zen/go/v1/messages',
  ]);
  await invoke('opencode', 'openai', '/chat/completions', 'project-2');
  assert.notEqual(outgoing[3].headers.get('x-opencode-session'), expected['x-opencode-session']);
  await invoke('opencode', 'openai', '/chat/completions', 'project-1', 'owner-2');
  assert.notEqual(outgoing[4].headers.get('x-opencode-session'), expected['x-opencode-session']);
  await invoke('deepseek', 'openai', '/chat/completions');
  assert.equal(outgoing[5].headers.get('x-opencode-session'), null);
  assert.equal(outgoing[5].headers.get('user-agent'), 'generic-sdk/1.0');
});

test('direct planning adapters send the same conversation headers for chat, Responses and Messages', async (t) => {
  process.env.CREDENTIAL_BROKER_ENABLED = 'false';
  process.env.BUMP_LOCAL_LLM_MODE = 'live';
  const requests: Array<{ url: string; headers: Headers }> = [];
  t.mock.method(globalThis, 'fetch', async (input: string | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.url;
    const headers = new Headers((init?.headers || (typeof input === 'string' ? undefined : input.headers)) as HeadersInit | undefined);
    requests.push({ url, headers });
    const payload = url.endsWith('/responses')
      ? { id: 'resp_test', object: 'response', status: 'completed', output: [{ type: 'message', id: 'msg_test', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '# Test plan', annotations: [] }] }], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
      : url.endsWith('/messages')
        ? { id: 'msg_test', type: 'message', role: 'assistant', content: [{ type: 'text', text: '# Test plan' }], model: 'minimax-m2.7', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }
        : { id: 'chat_test', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '# Test plan' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
    return new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } });
  });
  for (const model of ['kimi-k2.6', 'gpt-5.6-luna', 'minimax-m2.7']) {
    assert.equal(await generatePlan('Build a test app', [], {}, model, 'sk-test-only', 'project-direct'), '# Test plan');
  }
  assert.equal(requests.length, 3);
  const expected = openCodeRequestHeaders('project-direct');
  for (const request of requests) {
    assert.equal(request.headers.get('x-opencode-session'), expected['x-opencode-session']);
    assert.equal(request.headers.get('user-agent'), expected['user-agent']);
  }
});
