import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AVAILABLE_MODELS,
  DEFAULT_MODEL_ID,
  DEFAULT_MODEL_STRING,
  findModelConfig,
  getModelConfig,
  getModelString,
  isSupportedModel,
  normalizeModelId,
} from '../config/llm_models.js';
import { GEMINI_BYOK_MODELS, GEMINI_PLATFORM_MODELS, OPENAI_PLATFORM_MODELS } from '../../src/lib/builder/platform-models.js';
import { checkModelAccess } from '../../src/lib/builder/model-access.js';
import { normalizeReasoningEffort, reasoningControlForModel } from '../../src/lib/builder/reasoning-effort.js';
import { geminiThinkingConfig } from '../services/builderReasoning.js';
import { calculateCost } from '../models/TokenUsage.mongoose.js';
import { resolveGenerationCredential } from '../services/credentials/CredentialBrokerClient.js';

const requestedOpenCodeModels = [
  'grok-4.5', 'gpt-5.6-luna', 'glm-5.3', 'glm-5.2', 'glm-5.1',
  'kimi-k3', 'kimi-k2.7-code', 'kimi-k2.6',
  'deepseek-v4-pro', 'deepseek-v4.1-flash', 'mimo-v2.5', 'mimo-v2.5-pro',
  'minimax-m3', 'minimax-m2.7', 'minimax-m2.5',
  'qwen3.8-max', 'qwen3.7-max', 'qwen3.7-plus', 'qwen3.6-plus', 'hy3',
];

const requestedOllamaModels = [
  'ollama:glm-5.2', 'ollama:deepseek-v4-pro:preview', 'ollama:minimax-m2.7',
  'ollama:qwen3.5:397b', 'ollama:kimi-k2.6', 'ollama:deepseek-v4-flash:0731',
  'ollama:gemma4:31b', 'ollama:nemotron-3-ultra', 'ollama:nemotron-3-super',
  'ollama:deepseek-v4-flash:preview', 'ollama:nemotron-3-nano:30b',
  'ollama:deepseek-v4-pro:0813', 'ollama:gpt-oss:120b',
  'ollama:mistral-large-3:675b', 'ollama:glm-5.1', 'ollama:kimi-k2.7-code',
  'ollama:kimi-k3', 'ollama:minimax-m3', 'ollama:gpt-oss:20b',
];

const requestedDeepSeekModels = [
  'deepseek:deepseek-flash',
  'deepseek:deepseek-v4-pro',
];

test('GPT-6.2 Sol is the default platform model and Gemini choices remain selectable', () => {
  const platformModels = Object.values(AVAILABLE_MODELS).filter((model) => model.provider === 'gemini');
  assert.deepEqual(platformModels.map((model) => model.id), [
    'gemini-4-neon',
    'gemini-3.8-flash',
  ]);
  assert.deepEqual(platformModels.map((model) => ({ id: model.id, label: model.name })), GEMINI_PLATFORM_MODELS);
  assert.equal(DEFAULT_MODEL_ID, 'gpt-6.2-sol');
  assert.equal(DEFAULT_MODEL_STRING, 'gpt-6.2-sol');
  assert.equal(getModelConfig().id, DEFAULT_MODEL_ID);
  assert.equal(getModelString(), 'gpt-6.2-sol');
  assert.equal(findModelConfig('gemini-4-neon')?.requiresUserKey, false);
  assert.equal(normalizeModelId('gemini-3.8-flash'), 'gemini-3.8-flash');
  assert.equal(getModelString('gemini-3.8-flash'), 'gemini-3.8-flash');
  assert.equal(findModelConfig('gemini-3.8-flash')?.requiresUserKey, false);
});

test('omitted model IDs default to Sol and retired Gemini selections retain the Flash route', async () => {
  for (const omitted of [undefined, null, '']) assert.equal(normalizeModelId(omitted), DEFAULT_MODEL_ID);
  for (const legacyId of [
    'gemini-3.7-flash',
    'gemini-3-flash', 'gemini-3-flash-preview',
    'gemini-3.0-pro', 'gemini-3.0-pro-preview',
    'gemini-3.1-pro', 'gemini-3.1-pro-preview',
  ]) {
    assert.equal(normalizeModelId(legacyId), 'gemini-3.8-flash');
    assert.equal(isSupportedModel(legacyId), true);
    assert.equal(getModelString(legacyId), 'gemini-3.8-flash');
    const config = findModelConfig(legacyId);
    assert.ok(config);
    assert.equal(config.id, 'gemini-3.8-flash');
    assert.equal(config.provider, 'gemini');
    assert.equal(config.requiresUserKey, false);
    assert.equal(await resolveGenerationCredential({
      model: config,
      userId: 'test-owner',
      projectId: 'test-project',
      requestId: 'test-request',
    }), undefined);
  }
});

test('OpenAI platform and saved-key routes use the same model with distinct access rules', () => {
  for (const { id } of OPENAI_PLATFORM_MODELS) {
    const platform = findModelConfig(id);
    const byok = findModelConfig(`openai:${id}`);
    assert.equal(platform?.provider, 'openai');
    assert.equal(platform?.protocol, 'responses');
    assert.equal(platform?.modelString, id);
    assert.equal(byok?.modelString, id);
    assert.equal(byok?.requiresUserKey, true);
    assert.equal(checkModelAccess({ modelId: id, planId: 'free' }).ok, true);
    assert.equal(checkModelAccess({ modelId: byok?.id, planId: 'free' }).ok, false);
    assert.equal(checkModelAccess({ modelId: byok?.id, planId: 'solo', subscriptionStatus: 'active', hasApiKey: true, selectedKeyProvider: 'openai' }).ok, true);
    assert.equal(reasoningControlForModel(id), 'openai');
    assert.equal(reasoningControlForModel(byok?.id), 'openai');
  }
  assert.equal(normalizeReasoningEffort('max'), 'low');
  assert.equal(normalizeReasoningEffort('xhigh'), 'low');
  assert.deepEqual(geminiThinkingConfig('gemini-4-carbon', undefined), { thinkingLevel: 'LOW' });
  assert.deepEqual(geminiThinkingConfig('gemini:gemini-4-neon', 'high'), { thinkingLevel: 'HIGH' });
  assert.deepEqual(geminiThinkingConfig('gemini:gemini-2.5-flash', 'medium'), { thinkingLevel: 'MEDIUM' });
});

test('unrecognized model IDs remain unsupported instead of being accepted as the default', () => {
  assert.equal(normalizeModelId('unsupported-model'), 'unsupported-model');
  assert.equal(findModelConfig('unsupported-model'), undefined);
  assert.equal(isSupportedModel('unsupported-model'), false);
});

test('all requested OpenCode Go BYOK models are configured with their required protocols', () => {
  const configured = Object.values(AVAILABLE_MODELS)
    .filter((model) => model.provider === 'opencode')
    .map((model) => model.id);
  assert.deepEqual(configured, requestedOpenCodeModels);
  assert.equal(findModelConfig('gpt-5.6-luna')?.protocol, 'responses');
  assert.equal(findModelConfig('minimax-m3')?.protocol, 'messages');
  assert.equal(findModelConfig('qwen3.8-max')?.protocol, 'messages');
  assert.equal(findModelConfig('kimi-k3')?.protocol, 'chat_completions');
  assert.ok(configured.every((id) => findModelConfig(id)?.requiresUserKey));
});

test('current Ollama Cloud models are namespaced and route through BYOK chat completions', () => {
  const configured = Object.values(AVAILABLE_MODELS)
    .filter((model) => model.provider === 'ollama');
  assert.deepEqual(configured.map((model) => model.id), requestedOllamaModels);
  assert.ok(configured.every((model) => model.requiresUserKey && model.protocol === 'chat_completions'));
  assert.equal(findModelConfig('ollama:glm-5.2')?.provider, 'ollama');
  assert.equal(findModelConfig('ollama:glm-5.2')?.modelString, 'glm-5.2');
  assert.equal(findModelConfig('glm-5.2')?.provider, 'opencode');
});

test('native DeepSeek models are namespaced and route through BYOK chat completions', () => {
  const configured = Object.values(AVAILABLE_MODELS)
    .filter((model) => model.provider === 'deepseek');
  assert.deepEqual(configured.map((model) => model.id), requestedDeepSeekModels);
  assert.ok(configured.every((model) => model.requiresUserKey && model.protocol === 'chat_completions'));
  assert.equal(findModelConfig('deepseek:deepseek-flash')?.modelString, 'deepseek-flash');
  assert.equal(findModelConfig('deepseek:deepseek-v4-pro')?.modelString, 'deepseek-v4-pro');
  assert.equal(findModelConfig('deepseek-v4-flash')?.provider, 'opencode');
  for (const [legacy, canonical, upstream] of [
    ['deepseek-v4-flash', 'deepseek-v4.1-flash', 'deepseek-v4.1-flash'],
    ['deepseek:deepseek-v4-flash', 'deepseek:deepseek-flash', 'deepseek-flash'],
  ]) {
    assert.equal(normalizeModelId(legacy), canonical);
    assert.equal(findModelConfig(legacy)?.modelString, upstream);
    assert.equal(findModelConfig(canonical)?.supportsImageInput, true);
  }
  assert.equal(findModelConfig('deepseek-v4-pro')?.supportsImageInput, false);
  assert.equal(findModelConfig('deepseek:deepseek-v4-pro')?.supportsImageInput, false);
});

test('Gemini API models route to Google with the customer key and require a namespaced selection', () => {
  for (const { id } of GEMINI_BYOK_MODELS) {
    const config = findModelConfig(id);
    assert.ok(config);
    assert.equal(config.id, id);
    assert.equal(config.modelString, id.slice('gemini:'.length));
    assert.equal(config.provider, 'gemini');
    assert.equal(config.protocol, 'gemini');
    assert.equal(config.requiresUserKey, true);
  }
  assert.equal(findModelConfig('gemini-4-carbon')?.id, 'gemini-4-neon');
  assert.equal(findModelConfig('gemini:gemini-4-carbon')?.requiresUserKey, true);
  assert.equal(findModelConfig('gemini:gemini-3.7-flash')?.id, 'gemini:gemini-3.8-flash');
  assert.ok(GEMINI_BYOK_MODELS.every(({ id }) => /^gemini:gemini-(?:4-|3\.8-flash$)/.test(id)));
  assert.equal(findModelConfig('gemini:gemini-3.8-live'), undefined);
});

test('Gemini 3.1 Pro Preview uses the standard and long-context price tiers', () => {
  const standard = calculateCost('gemini-3.1-pro-preview', 1_000_000, 1_000_000, 0, 0, 0);
  const longContext = calculateCost('gemini-3.1-pro-preview', 1_000_000, 1_000_000, 0, 1_000_000, 0);
  assert.equal(standard, 14);
  assert.equal(longContext, 22);
});

test('Gemini 3.7 Flash retains its platform pricing schedule', () => {
  const beforeChange = calculateCost(
    'gemini-3.7-flash', 1_000_000, 1_000_000, 0, 0, 0,
    new Date('2026-08-30T00:00:00.000Z'),
  );
  assert.equal(beforeChange, 4.5);
});

test('Gemini 3.8 Flash accounts for input, output and cached input at its published rates', () => {
  const at = new Date('2026-12-31T23:59:59.999Z');
  assert.equal(calculateCost('gemini-3.8-flash', 1_000_000, 0, 0, 0, 0, at), 0.75);
  assert.equal(calculateCost('gemini-3.8-flash', 0, 1_000_000, 0, 0, 0, at), 3.75);
  assert.equal(calculateCost('gemini-3.8-flash', 1_000_000, 0, 1_000_000, 0, 0, at), 0.075);
  assert.equal(calculateCost('gemini-3.8-flash', 1_000_000, 1_000_000, 0, 1_000_000, 0, at), 4.5);
  assert.equal(calculateCost('gemini-3.8-flash', 1_000_000, 0, 1_000_000, 1_000_000, 1_000_000, at), 0.075);
});

test('Gemini 3.8 Flash applies its scheduled pricing change at the January 2027 boundary', () => {
  const at = new Date('2027-01-01T00:00:00.000Z');
  assert.equal(calculateCost('gemini-3.8-flash', 1_000_000, 0, 0, 0, 0, at), 1.5);
  assert.equal(calculateCost('gemini-3.8-flash', 0, 1_000_000, 0, 0, 0, at), 7.5);
  assert.equal(calculateCost('gemini-3.8-flash', 1_000_000, 0, 1_000_000, 0, 0, at), 0.15);
  assert.equal(calculateCost('gemini-3.8-flash', 1_000_000, 1_000_000, 0, 1_000_000, 0, at), 9);
  assert.equal(calculateCost('gemini-3.8-flash', 1_000_000, 0, 1_000_000, 1_000_000, 1_000_000, at), 0.15);
});
