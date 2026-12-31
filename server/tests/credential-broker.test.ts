import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  credentialAad,
  EnvelopeEncryptionService,
  type DataKeyWrapper,
} from '../services/credentials/EnvelopeEncryptionService.js';
import {
  createCredentialSession,
  verifyCredentialSession,
} from '../services/credentials/CredentialSessionService.js';
import {
  requireInternalRequest,
  signInternalRequest,
} from '../services/credentials/InternalRequestAuth.js';

class TestKeyWrapper implements DataKeyWrapper {
  private readonly wrappingKey = randomBytes(32);

  async wrap(plaintext: Buffer, aad: Buffer) {
    void aad;
    return {
      ciphertext: Buffer.from(plaintext.map((value, index) => value ^ this.wrappingKey[index])),
      keyName: 'test-key',
    };
  }

  async unwrap(ciphertext: Buffer, aad: Buffer, keyName: string) {
    void aad;
    assert.equal(keyName, 'test-key');
    return Buffer.from(ciphertext.map((value, index) => value ^ this.wrappingKey[index]));
  }
}

function aad(userId = 'auth0|user-1') {
  return credentialAad({
    environment: 'dev',
    userId,
    credentialId: '507f1f77bcf86cd799439011',
    provider: 'opencode',
  });
}

test('envelope encryption round-trips without placing plaintext in the record', async () => {
  const service = new EnvelopeEncryptionService(new TestKeyWrapper());
  const secret = 'sk-test-super-secret-value';
  const record = await service.encrypt(secret, aad());
  assert.equal(await service.decrypt(record, aad()), secret);
  assert.doesNotMatch(JSON.stringify(record), new RegExp(secret));
  assert.equal(Buffer.from(record.iv, 'base64').length, 12);
  assert.equal(Buffer.from(record.authTag, 'base64').length, 16);
});

test('credential ciphertext is bound to its authenticated owner metadata', async () => {
  const service = new EnvelopeEncryptionService(new TestKeyWrapper());
  const record = await service.encrypt('sk-test-super-secret-value', aad());
  await assert.rejects(service.decrypt(record, aad('auth0|different-user')));
  const tampered = { ...record, ciphertext: Buffer.from('tampered').toString('base64') };
  await assert.rejects(service.decrypt(tampered, aad()));
});

test('broker session is short-lived and provider scoped', () => {
  process.env.CREDENTIAL_BROKER_SESSION_SECRET = 'test-session-secret-that-is-at-least-thirty-two-characters';
  const token = createCredentialSession({
    sub: 'auth0|user-1',
    credentialId: '507f1f77bcf86cd799439011',
    provider: 'deepseek',
    modelId: 'deepseek:deepseek-v4-pro',
    projectId: '507f191e810c19729de860ea',
    requestId: 'request-1',
  });
  const claims = verifyCredentialSession(token);
  assert.equal(claims.sub, 'auth0|user-1');
  assert.equal(claims.provider, 'deepseek');
  assert.ok(typeof claims.exp === 'number' && typeof claims.iat === 'number');
  assert.ok((claims.exp as number) - (claims.iat as number) <= 2700);
});

test('internal session authentication rejects tampering and replay', async () => {
  Object.assign(process.env, { NODE_ENV: 'test' });
  delete process.env.REDIS_URI;
  process.env.CREDENTIAL_BROKER_INTERNAL_SECRET = 'test-internal-secret-that-is-at-least-thirty-two-characters';
  const path = '/internal/sessions';
  const body = Buffer.from(JSON.stringify({ credentialId: 'credential-1' }));
  const headers = signInternalRequest({ method: 'POST', path, body });

  async function invoke(signatureHeaders = headers) {
    let status = 200;
    let payload: unknown;
    let nextCalled = false;
    const req = {
      method: 'POST',
      originalUrl: path,
      rawBody: body,
      header(name: string) { return signatureHeaders[name.toLowerCase() as keyof typeof signatureHeaders]; },
    } as any;
    const res = {
      status(value: number) { status = value; return this; },
      json(value: unknown) { payload = value; return this; },
    } as any;
    await requireInternalRequest(req, res, () => { nextCalled = true; });
    return { status, payload, nextCalled };
  }

  const tampered = { ...headers, 'x-bumpai-service-signature': '0'.repeat(64) };
  assert.equal((await invoke(tampered)).status, 401);
  assert.equal((await invoke()).nextCalled, true);
  assert.equal((await invoke()).status, 409);
});

test('browser and websocket broker path uses credential IDs rather than recovered plaintext', async () => {
  const root = new URL('../../', import.meta.url);
  const [client, protocol, generate, legacyRoutes, manifest, providerProxy] = await Promise.all([
    readFile(new URL('src/lib/builder/server-client.ts', root), 'utf8'),
    readFile(new URL('src/lib/builder/protocol.ts', root), 'utf8'),
    readFile(new URL('server/websocket/handlers/generate.ts', root), 'utf8'),
    readFile(new URL('server/routes/apiKeyRoutes.ts', root), 'utf8'),
    readFile(new URL('k8s/v2/credential-broker.yaml', root), 'utf8'),
    readFile(new URL('server/services/credentials/ProviderProxy.ts', root), 'utf8'),
  ]);
  assert.match(client, /resolveProductionCredential/);
  assert.match(protocol, /apiKeyId\?: string/);
  assert.match(generate, /resolveGenerationCredential/);
  assert.match(legacyRoutes, /LEGACY_CREDENTIAL_ROUTE_DISABLED/);
  assert.match(manifest, /serviceAccountName: bumpai-credential-broker/);
  assert.match(manifest, /CREDENTIAL_KMS_KEY_NAME/);
  assert.doesNotMatch(manifest, /GEMINI_API_KEY|OPENCODE_API_KEY|DEEPSEEK_API_KEY|OLLAMA_API_KEY/);
  assert.match(providerProxy, /incomingUrl\.searchParams\.delete\('key'\)/);
  assert.match(providerProxy, /redirect: 'error'/);
  assert.match(providerProxy, /await pipeline/);
  assert.doesNotMatch(providerProxy, /req\.(?:body|query|headers)\.(?:baseUrl|upstream|target)/);
});

test('migrated legacy selections resolve to the new owner-scoped credential', async () => {
  const route = await readFile(new URL('../routes/credentialBrokerRoutes.ts', import.meta.url), 'utf8');
  assert.match(route, /findOne\(\{ userId, \$or: \[\{ _id: req\.params\.id \}, \{ migratedFromLegacyId: req\.params\.id \}\]/);
});
