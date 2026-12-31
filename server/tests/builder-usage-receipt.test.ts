import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { BILLING_TIERS } from '../billing/catalog.js';
import { creditsForBuildCost, estimatedBuildComputeUsd } from '../billing/buildPricing.js';
import { imageProviderUsage } from '../billing/imagePricing.js';
import { BuilderGeminiModel } from '../services/BuilderGeminiModel.js';
import { getModelConfig } from '../config/llm_models.js';
import { GEMINI_BYOK_MODELS, GEMINI_PLATFORM_MODELS, OPENAI_PLATFORM_MODELS } from '../../src/lib/builder/platform-models.js';
import { calculateCost, TokenUsage } from '../models/TokenUsage.mongoose.js';
import { Types } from 'mongoose';
import type { CallUsage } from '../billing/buildUsageMeter.js';

test('Carbon receipts retain provider cost and use Flash rates for platform credits', async (t) => {
  t.mock.method(TokenUsage.collection, 'insertOne', async () => ({ acknowledged: true }));
  const usage = {
    userId: 'test', projectId: new Types.ObjectId(), sessionId: 'test',
    inputTokens: 800_000, cachedTokens: 200_000, outputTokens: 100_000,
    over200kTokens: 800_000, cacheReadOver200k: 200_000,
  };
  for (const date of ['2026-11-25','2026-12-10','2027-01-01']) {
    const timestamp = new Date(date);
    const flash = calculateCost('gemini-3.8-flash', 800_000, 100_000, 200_000, 800_000, 200_000, timestamp);
    const receipt = await TokenUsage.create({ ...usage, modelName: 'gemini-4-carbon', providerMode: 'platform', timestamp });
    assert.equal(receipt.billableModelCostUsd, flash);
    assert.ok(receipt.cost > flash);
    const neon = await TokenUsage.create({ ...usage, modelName: 'gemini-4-neon', providerMode: 'platform', timestamp });
    assert.equal(neon.billableModelCostUsd, flash);
    assert.ok(Math.abs(neon.cost - 3.33) < 1e-9);
    const byok = await TokenUsage.create({ ...usage, modelName: 'gemini:gemini-4-carbon', providerMode: 'byok', timestamp });
    assert.equal(byok.cost, 0);
    assert.equal(byok.billableModelCostUsd, undefined);
    assert.equal(byok.totalTokens, 900_000);
    for (const { id } of OPENAI_PLATFORM_MODELS) {
      const openAI = await TokenUsage.create({ ...usage, modelName: id, providerMode: 'platform', timestamp });
      assert.equal(openAI.billableModelCostUsd, flash);
      assert.equal(openAI.cost, calculateCost(id, usage.inputTokens, usage.outputTokens, usage.cachedTokens, usage.over200kTokens, usage.cacheReadOver200k, timestamp));
      const openAIByok = await TokenUsage.create({ ...usage, modelName: `openai:${id}`, providerMode: 'byok', timestamp });
      assert.equal(openAIByok.cost, 0);
      assert.equal(openAIByok.billableModelCostUsd, undefined);
    }
  }
});

test('every selectable Gemini route sends uploaded images and preview screenshots to Google as inline data', async (t) => {
  const requests: Parameters<ChatGoogleGenerativeAI['completionWithRetry']>[0][] = [];
  t.mock.method(ChatGoogleGenerativeAI.prototype, 'completionWithRetry', async (request: typeof requests[number]) => {
    requests.push(request);
    return { response: {
      candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'Seen' }] }, finishReason: 'STOP' }],
    } };
  });

  const screenshot = 'cHJldmlldyBqcGVnIGZpeHR1cmU=';
  const history = [
    new HumanMessage({ content: [
      { type: 'text', text: 'Inspect the preview.' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,YXR0YWNobWVudA==' } },
    ] }),
    new AIMessage({ content: '', tool_calls: [{ name: 'inspect_preview', args: { route: '/' }, id: 'preview-1' }] }),
    new ToolMessage({ name: 'inspect_preview', content: '{"success":true}', tool_call_id: 'preview-1' }),
    new AIMessage('Ready to inspect the captured preview images.'),
    new HumanMessage({ content: [
      { type: 'text', text: '[Bump preview evidence]' },
      { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${screenshot}` } },
    ] }),
  ];
  const routes = [...GEMINI_PLATFORM_MODELS, ...GEMINI_BYOK_MODELS];
  for (const { id } of routes) {
    const model = getModelConfig(id).modelString;
    await new BuilderGeminiModel({ model, apiKey: 'fixture-key', maxRetries: 0 }).bindTools([]).invoke(history);
  }
  assert.equal(requests.length, routes.length);
  for (const request of requests) {
    assert.ok(typeof request === 'object' && request !== null && !Array.isArray(request) && 'contents' in request);
    assert.deepEqual(request.contents[0].parts[1], { inlineData: { mimeType: 'image/png', data: 'YXR0YWNobWVudA==' } });
    assert.ok(request.contents.flatMap(content => content.parts).some(part => part.functionResponse?.name === 'inspect_preview'));
    assert.deepEqual(request.contents.at(-1), {
      role: 'user', parts: [{ text: '[Bump preview evidence]' }, { inlineData: { mimeType: 'image/jpeg', data: screenshot } }],
    });
  }
});

test('Builder records both complete Gemini receipts across LangChain tool calls', async () => {
  const receipts: CallUsage[] = [];
  const requests: Array<{ path: string | undefined; key: string | string[] | undefined }> = [];
  let prompt = 1000;
  const server = createServer((req, res) => {
    requests.push({ path: req.url, key: req.headers['x-goog-api-key'] });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: prompt, cachedContentTokenCount: 600, candidatesTokenCount: 25,
        thoughtsTokenCount: 75, toolUsePromptTokenCount: 5, totalTokenCount: prompt + 105 },
    }));
    prompt += 200;
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const model = new BuilderGeminiModel({ model: getModelConfig('gemini:gemini-4-neon').modelString, apiKey: 'fixture-session-token',
      baseUrl: 'http://127.0.0.1:' + address.port + '/v1/providers/gemini/generative', maxRetries: 0 },
    { async beforeCall() {}, async record(usage) { receipts.push(usage); } });
    const bound = model.bindTools([]);
    for (let i = 0; i < 2; i++) {
      const reply = await bound.invoke('test');
      assert.equal(reply.usage_metadata?.output_tokens, 100);
    }
    assert.equal(receipts.length, 2);
    assert.deepEqual(requests, Array.from({ length: 2 }, () => ({
      path: '/v1/providers/gemini/generative/v1beta/models/gemini-4-neon:generateContent',
      key: 'fixture-session-token',
    })));
    assert.equal(receipts.reduce((sum, r) => sum + r.input_token_details!.cache_read!, 0), 1200);
    for (const receipt of receipts) {
      assert.equal(receipt.providerTotalTokens, receipt.input_tokens + receipt.output_tokens);
      assert.equal(receipt.thinkingTokens, 75);
    }
    assert.equal(calculateCost('gemini-3.8-flash', 1005, 100, 600, 0, 0, new Date('2026-11-23')),
      (405 * 0.75 + 600 * 0.075 + 100 * 3.75) / 1e6);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('1K image usage separates modality output and thinking, and flags fallback estimates', () => {
  const usage = imageProviderUsage({ promptTokenCount: 100, candidatesTokenCount: 1130,
    candidatesTokensDetails: [{ modality: 'IMAGE', tokenCount: 1120 }, { modality: 'TEXT', tokenCount: 10 }],
    thoughtsTokenCount: 20, totalTokenCount: 1250 }, true);
  assert.equal(usage.estimatedUsd, (25 + 33600 + 45) / 1e6);
  assert.equal(usage.estimatedOutput, false);
  assert.equal(usage.inputTokens! + usage.outputTokens!, usage.providerTotalTokens);
  assert.equal(imageProviderUsage(undefined, true).estimatedUsd, 0.0336);
  assert.equal(imageProviderUsage(undefined, true).estimatedOutput, true);
});

test('covered cost leaves at least ten percent gross margin at every current paid tier', () => {
  const directCost = 1 + estimatedBuildComputeUsd(3600000);
  for (const tier of BILLING_TIERS.filter(tier => tier.monthlyPriceUsd > 0)) {
    const issued = tier.credits;
    const revenue = tier.monthlyPriceUsd / issued * creditsForBuildCost(directCost);
    assert.ok(1 - directCost / revenue >= 0.10);
  }
  assert.equal(creditsForBuildCost(1), 22.23);
  assert.equal(creditsForBuildCost(0.09), 2);
});
