import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assertLocalConfiguration, isLocalMode } from '../local/config.js';
import { isDeterministicLocalProvider } from '../local/provider.js';
import { signInternalRequest } from '../services/credentials/InternalRequestAuth.js';

test('local HTTP authentication retains workspace roles and owner-scoped broker credentials', { timeout: 45000 }, async () => {
  assert.equal(isLocalMode(), true, 'Run this integration test through the isolated local environment');
  assert.equal(isDeterministicLocalProvider(), true, 'Dummy provider credentials are restricted to explicit fixture mode');
  assertLocalConfiguration();
  const appUrl = new URL(process.env.BUMP_LOCAL_APP_ORIGIN!);
  const origin = `http://127.0.0.1:${appUrl.port}`;
  const webFetch = (path: string, options: RequestInit = {}) => {
    const headers = new Headers(options.headers);
    headers.set('host', appUrl.host);
    return fetch(`${origin}${path}`, { ...options, headers, redirect: 'manual' });
  };
  const health = await (await fetch(`${process.env.BUMP_LOCAL_API_ORIGIN}/api/internal/health`)).json();
  assert.equal(health.localProviderMode, 'fixture', 'The running API must use fixture mode before testing dummy provider keys');
  const workspaceId = '000000000000000000000101';
  const suffix = randomUUID().slice(0, 8);
  const tokens = new Map<string, string>();
  let projectId: string | undefined;
  let credentialId: string | undefined;
  const api = (path: string, role: string, method = 'GET', body?: unknown) => webFetch(path, {
    method, headers: { authorization: `Bearer ${tokens.get(role)}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
  try {
    const rejected = await webFetch('/api/local/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@bump.local', password: 'wrong-password' }),
    });
    assert.equal(rejected.status, 401);
    assert.equal((await webFetch('/api/workspaces')).status, 401);
    for (const role of ['owner', 'editor', 'viewer']) {
      const login = await webFetch('/api/local/auth/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: `${role}@bump.local`, password: 'BumpLocal123!' }),
      });
      assert.equal(login.status, 200);
      const cookie = login.headers.get('set-cookie')!.split(';')[0];
      const profile = await webFetch('/auth/profile', { headers: { cookie } });
      assert.equal(profile.status, 200, 'Proxy profile endpoint must expose the signed local identity');
      assert.equal((await profile.json()).sub, `local|${role}`);
      const tokenResponse = await webFetch('/api/auth/token', { headers: { cookie } });
      assert.equal(tokenResponse.status, 200);
      tokens.set(role, (await tokenResponse.json()).token);
      const memberships = await api('/api/workspaces', role);
      assert.equal(memberships.status, 200);
      const workspace = (await memberships.json()).data.find((entry: { id: string }) => entry.id === workspaceId);
      assert.equal(workspace?.role, role);
    }

    const createBody = { name: `HTTP integration ${suffix}`, workspaceId, templateId: '000000000000000000000201' };
    assert.equal((await api('/api/projects', 'viewer', 'POST', createBody)).status, 403);
    const created = await api('/api/projects', 'owner', 'POST', createBody);
    assert.equal(created.status, 201);
    projectId = (await created.json()).project.id;
    // Activation copies the checkpoint asynchronously. Wait before scoped cleanup.
    for (let attempt = 0; attempt < 40; attempt++) {
      const state = await (await api(`/api/projects/${projectId}`, 'owner')).json();
      if (state.project?.status === 'active') break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.equal((await api(`/api/projects/${projectId}`, 'viewer', 'PATCH', { name: 'Forbidden edit' })).status, 403);
    const edited = await api(`/api/projects/${projectId}`, 'editor', 'PATCH', { name: `Edited ${suffix}` });
    assert.equal(edited.status, 200);
    assert.equal((await edited.json()).project.name, `Edited ${suffix}`);

    const secret = `local-fixture-${suffix}-provider-key`;
    const stored = await api('/api/api-key/keys', 'owner', 'POST', { provider: 'deepseek', key: secret, label: `HTTP fixture ${suffix}` });
    assert.equal(stored.status, 201);
    const material = await stored.text();
    assert.ok(!material.includes(secret), 'Credential response must contain only masked key metadata');
    credentialId = JSON.parse(material).key.id;
    const otherKeys = await (await api('/api/api-key/keys', 'editor')).json();
    assert.ok(!otherKeys.keys.some((key: { id: string }) => key.id === credentialId));
    assert.equal((await api(`/api/api-key/keys/${credentialId}`, 'editor', 'DELETE')).status, 404);

    const broker = process.env.CREDENTIAL_BROKER_INTERNAL_URL!;
    const sessionBody = Buffer.from(JSON.stringify({ userId: 'local|owner', credentialId, provider: 'deepseek', modelId: 'deepseek:deepseek-v4-pro', projectId, requestId: `http-integration-${suffix}` }));
    const sessionHeaders = { 'content-type': 'application/json', ...signInternalRequest({ method: 'POST', path: '/internal/sessions', body: sessionBody }) };
    const sessionResponse = await fetch(`${broker}/internal/sessions`, { method: 'POST', headers: sessionHeaders, body: sessionBody });
    assert.equal(sessionResponse.status, 200);
    const brokerToken = (await sessionResponse.json()).token;
    const replay = await fetch(`${broker}/internal/sessions`, { method: 'POST', headers: sessionHeaders, body: sessionBody });
    assert.equal(replay.status, 409);
    const completion = await fetch(`${broker}/v1/providers/deepseek/openai/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${brokerToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-v4-pro', messages: [{ role: 'user', content: 'Hello' }], stream: false }),
    });
    assert.equal(completion.status, 200);
    assert.match((await completion.json()).choices[0].message.content, /Local provider response/);
  } finally {
    if (credentialId) assert.equal((await api(`/api/api-key/keys/${credentialId}`, 'owner', 'DELETE')).status, 200);
    if (projectId) assert.equal((await api(`/api/projects/${projectId}`, 'owner', 'DELETE')).status, 200);
  }
});
