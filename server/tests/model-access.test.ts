import test from 'node:test';
import assert from 'node:assert/strict';
import { checkModelAccess, resolveModelApiKeyId } from '../../src/lib/builder/model-access.js';

test('platform Bump AI models are available on the free plan', () => {
  assert.equal(checkModelAccess({ modelId: 'gemini-4-carbon', planId: 'free', subscriptionStatus: 'free' }).ok, true);
  assert.equal(checkModelAccess({ modelId: 'gemini-3.8-flash', planId: 'free', subscriptionStatus: 'free' }).ok, true);
  assert.equal(checkModelAccess({ modelId: 'gemini-3.1-pro-preview', planId: 'free', subscriptionStatus: 'free' }).ok, true);
  assert.equal(checkModelAccess({ modelId: 'gemini-3.7-flash', planId: 'free', subscriptionStatus: 'free' }).ok, true);
});

test('Gemini API models use the saved Google key only on a paid plan', () => {
  const keys = [
    { id: 'open-code', provider: 'opencode' as const },
    { id: 'google', provider: 'gemini' as const, isDefault: true },
  ];
  const modelId = 'gemini:gemini-4-neon';
  assert.equal(resolveModelApiKeyId(keys, modelId, 'open-code'), 'google');
  assert.equal(resolveModelApiKeyId(keys, 'gemini-4-carbon', 'google'), null);
  assert.equal(checkModelAccess({ modelId, planId: 'free', hasApiKey: true }).ok, false);
  assert.equal(checkModelAccess({ modelId, planId: 'solo', subscriptionStatus: 'active', hasApiKey: true, selectedKeyProvider: 'opencode' }).ok, false);
  assert.equal(checkModelAccess({ modelId, planId: 'solo', subscriptionStatus: 'active', hasApiKey: true, selectedKeyProvider: 'gemini' }).ok, true);
});

test('BYOK models are rejected before generation without a key and paid plan', () => {
  const result = checkModelAccess({ modelId: 'ollama:glm-5.2', planId: 'free', subscriptionStatus: 'free' });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'BYOK_REQUIRES_PAID_PLAN');
    assert.match(result.message, /API key.*active Solo or Team plan/);
  }
});

test('BYOK models require an active paid subscription even when a key exists', () => {
  const result = checkModelAccess({
    modelId: 'deepseek:deepseek-v4-flash',
    planId: 'solo',
    subscriptionStatus: 'past_due',
    hasApiKey: true,
    selectedKeyProvider: 'deepseek',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'BYOK_REQUIRES_PAID_PLAN');
});

test('BYOK models require a matching provider key on active paid plans', () => {
  const result = checkModelAccess({
    modelId: 'deepseek:deepseek-v4-flash',
    planId: 'solo',
    subscriptionStatus: 'active',
    hasApiKey: true,
    selectedKeyProvider: 'ollama',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'PROVIDER_KEY_REQUIRED');
});

test('BYOK models pass with a matching key and active paid plan', () => {
  assert.equal(checkModelAccess({
    modelId: 'grok-4.5',
    planId: 'team',
    subscriptionStatus: 'trialing',
    hasApiKey: true,
    selectedKeyProvider: 'opencode',
  }).ok, true);
});

test('saved key selection is restored for the current BYOK model provider', () => {
  const keys = [
    { id: 'deepseek-key', provider: 'deepseek' as const },
    { id: 'opencode-key', provider: 'opencode' as const, isDefault: true },
  ];

  assert.equal(resolveModelApiKeyId(keys, 'deepseek-v4-pro', null), 'opencode-key');
  assert.equal(resolveModelApiKeyId(keys, 'deepseek:deepseek-v4-pro', null), 'deepseek-key');
  assert.equal(resolveModelApiKeyId(keys, 'gemini-3.8-flash', 'opencode-key'), null);
  assert.equal(resolveModelApiKeyId(keys, 'gemini-3.1-pro-preview', 'opencode-key'), null);
  assert.equal(resolveModelApiKeyId(keys, 'gemini-3.7-flash', 'opencode-key'), null);
});

test('stale or cross-account key IDs fall back to a matching saved key', () => {
  const keys = [
    { id: 'older-opencode-key', provider: 'opencode' as const },
    { id: 'default-opencode-key', provider: 'opencode' as const, isDefault: true },
  ];

  assert.equal(resolveModelApiKeyId(keys, 'deepseek-v4-pro', 'missing-key'), 'default-opencode-key');
  assert.equal(resolveModelApiKeyId(keys, 'deepseek-v4-pro', 'older-opencode-key'), 'older-opencode-key');
});
