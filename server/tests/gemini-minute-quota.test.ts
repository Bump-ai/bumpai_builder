import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { geminiMinuteRetryMs, invokeWithGeminiMinuteRetry } from '../services/geminiMinuteQuota.js';

const details = [
  { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [
    { quotaId: 'GenerateContentPaidTierInputTokensPerModelPerMinute-PaidTier3' },
  ] },
  { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '7s' },
];
const error = () => Object.assign(new Error('Please retry in 7.87382881s.'), { status: 429, errorDetails: details });

test('the installed Google adapter preserves the per-minute rejection and the retry reuses the same call', async () => {
  let calls = 0;
  const server = createServer((_req, res) => {
    if (++calls === 1) {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota. Please retry in 7.87382881s.', details } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: '+JSON.stringify({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'done' }] }, finishReason: 'STOP' }] })+'\n\n');
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const model = new ChatGoogleGenerativeAI({ apiKey: 'fixture', model: 'gemini-test', streaming: true, baseUrl: `http://127.0.0.1:${address.port}` });
    const waits: number[] = [];
    const reply = await invokeWithGeminiMinuteRetry(() => model.invoke('test'), undefined, async ms => { waits.push(ms); });
    assert.equal(reply.content, 'done');
    assert.equal(calls, 2);
    assert.equal(waits.length, 1);
    assert.ok(waits[0] >= 7874 && waits[0] <= 22874);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('daily quotas, ambiguous responses and long waits are terminal', async () => {
  const daily = { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'PerDay' }] };
  assert.equal(geminiMinuteRetryMs(Object.assign(error(), { errorDetails: [...details, daily] })), null);
  assert.equal(geminiMinuteRetryMs(Object.assign(error(), { status: 503 })), null);
  assert.equal(geminiMinuteRetryMs(Object.assign(error(), { errorDetails: [] })), null);
  const long = Object.assign(error(), { errorDetails: [details[0], { ...details[1], retryDelay: '300s' }] });
  await assert.rejects(invokeWithGeminiMinuteRetry(async () => { throw long; }, undefined, async () => assert.fail()), err => err === long);
});

test('cancellation during a quota wait prevents another call and repeated rejections end after five retries', async () => {
  let calls = 0;
  const ctrl = new AbortController();
  const rejected = async () => { calls++; throw error(); };
  await assert.rejects(invokeWithGeminiMinuteRetry(rejected, ctrl.signal, async () => { ctrl.abort(); }), { name: 'AbortError' });
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(invokeWithGeminiMinuteRetry(rejected, undefined, async () => {}), /retry in/);
  assert.equal(calls, 6);
});
