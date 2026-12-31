import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { verifyProviderIdentity } from '../services/app-auth/social.js';

test('Apple and Microsoft verify fixed JWKS, issuer, audience, expiry, nonce and provider identity', async context => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKey = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'database-provider-test', use: 'sig', issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0' };
  const tenant = '12345678-1234-1234-1234-123456789abc';
  context.mock.method(globalThis, 'fetch', async (input: any) => {
    assert.ok(['https://appleid.apple.com/auth/keys','https://login.microsoftonline.com/common/discovery/v2.0/keys'].includes(String(input)));
    return new Response(JSON.stringify({ keys: [publicKey] }), { headers: { 'content-type': 'application/json' } });
  });
  const before = { apple: process.env.APP_AUTH_APPLE_CLIENT_ID, microsoft: process.env.APP_AUTH_MICROSOFT_CLIENT_ID };
  process.env.APP_AUTH_APPLE_CLIENT_ID = 'database-test-apple'; process.env.APP_AUTH_MICROSOFT_CLIENT_ID = 'database-test-microsoft';
  const sign = (provider: 'apple' | 'microsoft', extra: any = {}, options: any = {}) => jwt.sign({ sub: 'subject-123', nonce: 'expected-nonce', email: 'person@example.test', email_verified: true, ...(provider === 'microsoft' ? { tid: tenant } : {}), ...extra }, keys.privateKey, { algorithm: 'RS256', keyid: publicKey.kid, issuer: provider === 'apple' ? 'https://appleid.apple.com' : `https://login.microsoftonline.com/${tenant}/v2.0`, audience: `database-test-${provider}`, expiresIn: 300, ...options });
  try {
    const apple = await verifyProviderIdentity('apple', sign('apple'), 'expected-nonce');
    assert.equal(apple.emailVerified, true); assert.equal(apple.subject, 'subject-123');
    const microsoft = await verifyProviderIdentity('microsoft', sign('microsoft'), 'expected-nonce');
    assert.equal(microsoft.emailVerified, false); assert.equal(microsoft.subject, `${tenant}:subject-123`);
    for (const provider of ['apple', 'microsoft'] as const) {
      await assert.rejects(verifyProviderIdentity(provider, sign(provider), 'wrong-nonce'));
      await assert.rejects(verifyProviderIdentity(provider, sign(provider, {}, { audience: 'another-client' }), 'expected-nonce'));
      await assert.rejects(verifyProviderIdentity(provider, sign(provider, {}, { issuer: 'https://attacker.example' }), 'expected-nonce'));
      await assert.rejects(verifyProviderIdentity(provider, sign(provider, {}, { expiresIn: -60 }), 'expected-nonce'));
    }
    await assert.rejects(verifyProviderIdentity('apple', sign('apple', { email_verified: false }), 'expected-nonce'));
    await assert.rejects(verifyProviderIdentity('microsoft', sign('microsoft', { tid: 'not-a-tenant' }), 'expected-nonce'));
  } finally {
    for (const [key,value] of Object.entries({ APP_AUTH_APPLE_CLIENT_ID: before.apple, APP_AUTH_MICROSOFT_CLIENT_ID: before.microsoft })) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
