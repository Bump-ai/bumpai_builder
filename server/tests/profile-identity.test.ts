import assert from 'node:assert/strict';
import test from 'node:test';
import { authenticatedProfileIdentity, ProfileIdentityUnavailableError } from '../authenticatedProfileEmail.js';
import { syncProfile } from '../controllers/profile/profileSyncController.js';
import { Profile } from '../models/Profile.mongoose.js';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import { deliverNextWelcomeEmail, queueWelcomeEmail } from '../services/PlatformWelcomeEmailService.js';

const subject = 'google-oauth2|example';
const issuer = 'https://tenant.example/';
const authorization = 'Bearer test-access-token';
const reply = (body: unknown, status = 200): typeof fetch => async () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('uses a validated token email without an upstream request', async () => {
  assert.deepEqual(await authenticatedProfileIdentity(subject, ' Me@Example.com ', authorization, {
    issuer, fetch: async () => { throw new Error('should not fetch'); },
  }), { email: 'me@example.com', verified: false });
});

test('resolves omitted access-token email from the matching Auth0 userinfo subject', async () => {
  const result = await authenticatedProfileIdentity(subject, undefined, authorization, {
    issuer,
    fetch: async (url, init) => {
      assert.equal(String(url), `${issuer}userinfo`);
      assert.equal(new Headers(init?.headers).get('Authorization'), authorization);
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.cache, 'no-store');
      assert(init?.signal);
      return new Response(JSON.stringify({ sub: subject, email: ' Me@Example.com ', email_verified: true }));
    },
  });
  assert.deepEqual(result, { email: 'me@example.com', verified: true });
});

test('only a boolean true from authenticated identity marks an email as verified', async () => {
  for (const value of [false, 'true', undefined]) {
    assert.deepEqual(await authenticatedProfileIdentity(subject, 'me@example.com', authorization, {
      tokenEmailVerified: value,
    }), { email: 'me@example.com', verified: false });
    assert.deepEqual(await authenticatedProfileIdentity(subject, undefined, authorization, {
      issuer, fetch: reply({ sub: subject, email: 'me@example.com', email_verified: value }),
    }), { email: 'me@example.com', verified: false });
  }
  assert.deepEqual(await authenticatedProfileIdentity(subject, 'me@example.com', authorization, {
    tokenEmailVerified: true,
  }), { email: 'me@example.com', verified: true });
});

test('only new eligible production profiles queue a welcome after verifying their own email', async (t) => {
  const before = process.env.BUMPAI_ENVIRONMENT;
  process.env.BUMPAI_ENVIRONMENT = 'prod';
  t.after(() => { if (before === undefined) delete process.env.BUMPAI_ENVIRONMENT; else process.env.BUMPAI_ENVIRONMENT = before; });
  let queuedFilter: unknown;
  const update = t.mock.method(Profile, 'updateOne', async (filter: unknown) => {
    queuedFilter = filter;
    return { modifiedCount: 1 };
  });
  const profile = new Profile({ email: 'me@example.com', name: 'Example' });
  await queueWelcomeEmail(profile, { email: profile.email, verified: true });
  profile.welcomeEmail = { eligible: true };
  await queueWelcomeEmail(profile, { email: profile.email, verified: false });
  await queueWelcomeEmail(profile, { email: 'different@example.com', verified: true });
  assert.equal(update.mock.callCount(), 0);
  await queueWelcomeEmail(profile, { email: profile.email, verified: true });
  assert.equal(update.mock.callCount(), 1);
  assert.deepEqual(queuedFilter, {
    _id: profile._id,
    email: profile.email,
    deletedAt: null,
    'welcomeEmail.eligible': true,
    'welcomeEmail.queuedAt': { $exists: false },
  });
  assert.equal(profile.toJSON().welcomeEmail, undefined);
});

test('welcome email retries with the same provider key and clears the claim after acceptance', async (t) => {
  const now = new Date();
  const mockProfile = { _id: 'profile-fixture', email: 'me@example.com', welcomeEmail: { queuedAt: now } };
  t.mock.method(Profile, 'findOneAndUpdate', () => ({ select: () => ({ lean: async () => mockProfile }) }));
  const update = t.mock.method(Profile, 'updateOne', async () => ({ modifiedCount: 1 }));
  const bodies: string[] = [];
  const keys: (string | null)[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    bodies.push(String(init.body));
    keys.push(new Headers(init.headers).get('Idempotency-Key'));
    return new Response('{}', { status: keys.length === 1 ? 503 : 200 });
  });
  assert.equal(await deliverNextWelcomeEmail('fixture', now), false);
  assert.equal(update.mock.callCount(), 0);
  assert.equal(await deliverNextWelcomeEmail('fixture', new Date(now.getTime() + 5 * 60_000)), true);
  assert.deepEqual(keys, ['platform-welcome/profile-fixture', 'platform-welcome/profile-fixture']);
  assert.equal(bodies[0], bodies[1]);
  assert.equal(JSON.parse(bodies[0]).subject, 'Welcome to Bump AI');
  assert.equal(update.mock.callCount(), 1);
});

test('rejects a userinfo subject belonging to another identity', async () => {
  await assert.rejects(authenticatedProfileIdentity(subject, undefined, authorization, {
    issuer, fetch: reply({ sub: 'google-oauth2|other', email: 'victim@example.com' }),
  }), ProfileIdentityUnavailableError);
});

test('fails without creating a fallback identity on upstream errors or malformed responses', async () => {
  for (const upstream of [reply({}, 401), reply({}, 429), reply({}, 503), reply({ sub: subject, email: 'invalid' }),
    (async () => { throw new Error('timeout'); }) as typeof fetch]) {
    await assert.rejects(authenticatedProfileIdentity(subject, undefined, authorization, { issuer, fetch: upstream }),
      ProfileIdentityUnavailableError);
  }
});

test('preserves support for identities whose verified userinfo has no email', async () => {
  assert.deepEqual(await authenticatedProfileIdentity(subject, undefined, authorization, {
    issuer, fetch: reply({ sub: subject }),
  }), { email: '', verified: false });
});

test('rejects missing bearer credentials and insecure issuer without fetching', async () => {
  const upstream: typeof fetch = async () => { throw new Error('should not fetch'); };
  for (const [base, bearer] of [[issuer, undefined], ['http://tenant.example/', authorization]]) {
    await assert.rejects(authenticatedProfileIdentity(subject, undefined, bearer, { issuer: base, fetch: upstream }),
      ProfileIdentityUnavailableError);
  }
});

test('profile sync repairs an existing placeholder from Auth0 and ignores forged body email', async (t) => {
  const beforeIssuer = process.env.AUTH0_ISSUER_BASE_URL;
  process.env.AUTH0_ISSUER_BASE_URL = issuer;
  t.after(() => { if (beforeIssuer === undefined) delete process.env.AUTH0_ISSUER_BASE_URL; else process.env.AUTH0_ISSUER_BASE_URL = beforeIssuer; });
  t.mock.method(globalThis, 'fetch', reply({ sub: subject, email: 'me@example.com', email_verified: true }));
  let saved = 0;
  const existing = { _id: 'existing-id', auth0Id: subject, username: 'existing-handle',
    email: 'old@placeholder.email', name: 'Original', knownDevices: [], async save() { saved++; } };
  t.mock.method(Profile, 'findOne', (filter: Record<string, unknown>) => filter.auth0Id
    ? { select: async () => existing } : { select: () => ({ lean: async () => null }) });
  t.mock.method(WorkspaceMember, 'findOne', async () => ({ userId: subject }));
  const req = { userId: subject, body: { sub: subject, name: 'Me', email: 'forged@example.com' },
    headers: { authorization }, socket: {} };
  let status = 0; let payload: any;
  const res = { status(code: number) { status = code; return this; }, json(body: unknown) { payload = body; } };
  await syncProfile(req, res);
  assert.equal(status, 200); assert.equal(saved, 1);
  assert.equal(payload.data.email, 'me@example.com'); assert.equal(payload.data._id, 'existing-id');
  assert.equal(payload.data.username, 'existing-handle');
});

test('profile sync writes nothing when Auth0 cannot verify identity', async (t) => {
  const beforeIssuer = process.env.AUTH0_ISSUER_BASE_URL;
  process.env.AUTH0_ISSUER_BASE_URL = issuer;
  t.after(() => { if (beforeIssuer === undefined) delete process.env.AUTH0_ISSUER_BASE_URL; else process.env.AUTH0_ISSUER_BASE_URL = beforeIssuer; });
  t.mock.method(globalThis, 'fetch', reply({}, 503));
  const database = t.mock.method(Profile, 'findOne', () => { throw new Error('must not access database'); });
  let status = 0;
  const res = { status(code: number) { status = code; return this; }, json() {} };
  await syncProfile({ userId: subject, body: { email: 'forged@example.com' }, headers: { authorization } }, res);
  assert.equal(status, 503); assert.equal(database.mock.callCount(), 0);
});
