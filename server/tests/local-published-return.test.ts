import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import express from 'express';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import { createLocalSession, LOCAL_SESSION_COOKIE } from '../local/auth.js';

test('local published access and login preserve production permissions and the requested page', async (t) => {
  const settings = {
    BUMP_LOCAL_MODE: 'true', NODE_ENV: 'test', ROLE: 'prewarm_worker',
    BUMP_LOCAL_AUTH_SECRET: 'published-return-test-auth-secret-at-least-32',
    PUBLISHED_SITE_SECRET: 'fixture'.repeat(6),
    BUMP_LOCAL_APP_ORIGIN: 'http://app.bump.localhost:3100',
    BUMP_LOCAL_CONTENT_ORIGIN: 'http://127.0.0.1:3102',
  };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const { canReadPublished, localRoutes, resolveLocalPublishedReturnTo } = await import('../local/routes.js');
  const owner = { sub: 'local|owner', email: 'owner@bump.local', name: 'Local Owner' };
  const project = {
    _id: '000000000000000000000301', userId: owner.sub, workspaceId: '000000000000000000000101',
    publishVisibility: 'selected', publishAllowedMembers: ['local|editor'], sharedWith: [] as { userId: string }[],
  };
  const site = 'http://studio.published.bump.localhost:3102';
  const destination = `${site}/reports/weekly?filter=open&sort=due#details`;

  await t.test('only the exact published origin is accepted and cleanup preserves app state', () => {
    const clean = resolveLocalPublishedReturnTo('studio', `${site}/reports?filter=open&__bumpai_auth=expired#details`);
    assert.equal(clean?.toString(), `${site}/reports?filter=open#details`);
    assert.equal(resolveLocalPublishedReturnTo('studio', '/reports?filter=open#details')?.toString(), `${site}/reports?filter=open#details`);
    assert.equal(resolveLocalPublishedReturnTo('studio')?.toString(), `${site}/`);
    for (const rejected of [
      'https://example.com/reports', 'http://other.published.bump.localhost:3102/reports',
      'http://app.bump.localhost:3100/dashboard', `${site}:9999/reports`,
      'http://studio.published.bump.localhost:3103/reports', '//example.com/reports',
      'http://user:password@studio.published.bump.localhost:3102/reports',
      'javascript:alert(1)', '/\\example.com/reports', '/reports\r\nLocation: https://example.com',
      '', null, ['https://example.com'],
    ]) assert.equal(resolveLocalPublishedReturnTo('studio', rejected), null);
  });

  await t.test('owning a restricted project does not bypass selected or workspace access', async () => {
    assert.equal(await canReadPublished(project, owner.sub), false);
    assert.equal(await canReadPublished(project, 'local|editor'), true);
    assert.equal(await canReadPublished({ ...project, publishAllowedMembers: [owner.sub] }, owner.sub), true);
    assert.equal(await canReadPublished({ ...project, sharedWith: [{ userId: owner.sub }] }, owner.sub), true);
    const membership = t.mock.method(WorkspaceMember, 'exists', async () => null);
    assert.equal(await canReadPublished({ ...project, publishVisibility: 'workspace' }, owner.sub), false);
    membership.mock.restore();
    assert.equal(await canReadPublished({ ...project, publishVisibility: 'public' }, null), true);
  });

  t.mock.method(ProjectMetadata, 'findOne', () => ({ lean: async () => project }));
  const app = express();
  app.use('/api/local', localRoutes);
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${address.port}/api/local/published-auth`;
  const requestUrl = `${endpoint}?${new URLSearchParams({ subdomain: 'studio', returnTo: destination })}`;
  const cookie = `${LOCAL_SESSION_COOKIE}=${createLocalSession(owner)}`;

  await t.test('login callback retains the complete destination and rejects an external return', async () => {
    const response = await fetch(requestUrl, { redirect: 'manual' });
    assert.equal(response.status, 302);
    const login = new URL(response.headers.get('location')!);
    assert.equal(login.origin, settings.BUMP_LOCAL_APP_ORIGIN);
    assert.equal(login.pathname, '/auth/login');
    const callback = new URL(login.searchParams.get('returnTo')!, settings.BUMP_LOCAL_APP_ORIGIN);
    assert.equal(callback.pathname, '/api/local/published-auth');
    assert.equal(callback.searchParams.get('returnTo'), destination);
    const invalid = await fetch(`${endpoint}?subdomain=studio&returnTo=https%3A%2F%2Fexample.com`, { redirect: 'manual' });
    assert.equal(invalid.status, 400);
  });

  await t.test('handoff signs the original destination only after the selected user is allowed', async () => {
    const denied = await fetch(requestUrl, { headers: { cookie }, redirect: 'manual' });
    assert.equal(denied.status, 403);
    project.publishAllowedMembers.push(owner.sub);
    const allowed = await fetch(requestUrl, { headers: { cookie }, redirect: 'manual' });
    assert.equal(allowed.status, 302);
    assert.equal(allowed.headers.get('cache-control'), 'private, no-store');
    const handoff = new URL(allowed.headers.get('location')!);
    assert.equal(handoff.pathname, '/reports/weekly');
    assert.equal(handoff.searchParams.get('filter'), 'open');
    assert.equal(handoff.hash, '#details');
    const claims = jwt.verify(handoff.searchParams.get('__bumpai_auth')!, settings.PUBLISHED_SITE_SECRET, {
      algorithms: ['HS256'], audience: 'bump-local-content',
    }) as JwtPayload;
    assert.equal(claims.purpose, 'local-published-handoff');
    assert.equal(claims.projectId, project._id);
    assert.equal(claims.returnTo, destination);
    assert.equal(resolveLocalPublishedReturnTo('studio', handoff.toString())?.toString(), destination);
  });
});
