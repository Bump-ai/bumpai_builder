import assert from 'node:assert/strict';
import test from 'node:test';
import Redis from 'ioredis';
import mongoose from 'mongoose';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import RunnerInstance from '../models/RunnerInstance.mongoose.js';
import { createRunnerPresenceLease, createRunnerWorkLease, getRunnerActivity } from '../services/runners/RunnerPresenceService.js';
import { RunnerReconciler } from '../services/runners/RunnerReconciler.js';
import { withRunnerLeadership } from '../services/runners/RunnerRequestContext.js';
import { PRESENCE_LEASE_LUA } from '../services/runners/RunnerPresenceScripts.js';

test('distributed tab leases, work protection, and controller drain fencing', async t => {
  const oldUri = process.env.REDIS_URI;
  const oldEnvironment = process.env.BUMPAI_ENVIRONMENT;
  process.env.REDIS_URI = 'redis://127.0.0.1:1';
  process.env.BUMPAI_ENVIRONMENT = 'dev';
  t.after(() => {
    if (oldUri === undefined) delete process.env.REDIS_URI; else process.env.REDIS_URI = oldUri;
    if (oldEnvironment === undefined) delete process.env.BUMPAI_ENVIRONMENT; else process.env.BUMPAI_ENVIRONMENT = oldEnvironment;
  });
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000_000 });
  const members = new Map<string, Map<string, number>>();
  const set = (key: string) => { if (!members.has(key)) members.set(key, new Map()); return members.get(key)!; };
  const absent = new Map<string, number>();
  t.mock.method(Redis.prototype, 'connect', async () => {});
  t.mock.method(Redis.prototype, 'multi', () => {
    const transaction: any = {
      zadd(key: string, score: number, member: string) { set(key).set(member, score); return transaction; },
      pexpire() { return transaction; }, async exec() { return [[null, 1], [null, 1]]; },
    }; return transaction;
  });
  t.mock.method(Redis.prototype, 'zrem', async (key: string, member: string) => Number(set(key).delete(member)));
  t.mock.method(Redis.prototype, 'zremrangebyscore', async (key: string, _min: string, now: number) => {
    for (const [member, expiry] of set(key)) if (expiry <= now) set(key).delete(member);
    return 0;
  });
  t.mock.method(Redis.prototype, 'zcard', async (key: string) => set(key).size);
  t.mock.method(Redis.prototype, 'eval', async (script: string, _keys: number, key: string, _state: string, action: string, now: number, ttl: number, member: string) => {
    assert.equal(script, PRESENCE_LEASE_LUA);
    const leases = set(key);
    const last = Math.max(0, ...leases.values());
    for (const [id, deadline] of leases) if (deadline <= now) leases.delete(id);
    if (action === 'refresh') leases.set(member, now + ttl);
    if (action === 'release') leases.delete(member);
    if (leases.size) absent.delete(key);
    else if (!absent.has(key)) absent.set(key, last && last <= now ? last : now);
    return [leases.size, absent.get(key) || 0];
  });
  const ai = '111111111111111111111111';
  const projectId = '222222222222222222222222';
  let version = 0;
  let lastGenerationActivity: Date | undefined;
  let draining = false;
  let forceConflict = false;
  t.mock.method(ProjectMetadata, 'updateOne', async (filter: any, update: any) => {
    if (filter.runnerActivityVersion !== undefined) {
      if (forceConflict || filter.runnerActivityVersion !== version) return { matchedCount: 0, modifiedCount: 0 };
      draining = true;
    } else if (draining) return { matchedCount: 0, modifiedCount: 0 };
    if (update.$currentDate?.runnerLastGenerationActivityAt) lastGenerationActivity = new Date();
    if (update.$inc?.runnerActivityVersion) version++;
    return { matchedCount: 1, modifiedCount: 1 };
  });
  const first = createRunnerPresenceLease(ai, 'session', 'user', 'chrome-tab');
  const second = createRunnerPresenceLease(ai, 'session', 'user', 'firefox-tab');
  await first.refresh(); await second.refresh();
  assert.deepEqual(await getRunnerActivity('dev', ai), { presence: 2, work: 0 });
  await first.release();
  assert.equal((await getRunnerActivity('dev', ai)).presence, 1, 'closing one browser never removes the other');
  assert.equal((await getRunnerActivity('prod', ai)).presence, 0, 'environment isolation');
  t.mock.timers.tick(119_999);
  assert.equal((await getRunnerActivity('dev', ai)).presence, 1);
  t.mock.timers.tick(1);
  assert.equal((await getRunnerActivity('dev', ai)).presence, 0, 'crashed browser expires without unload');
  const firstAbsence = (await getRunnerActivity('dev', ai)).noEditorsSince;
  await second.refresh();
  t.mock.timers.tick(1000);
  await second.release();
  assert.ok((await getRunnerActivity('dev', ai)).noEditorsSince! > firstAbsence!, 'reconnect resets absence even without a controller poll');

  const work = createRunnerWorkLease(ai, 'request');
  await work.refresh();
  assert.equal((await getRunnerActivity('dev', ai)).work, 1);
  await work.release();
  const runner: any = { _id: 'row', runnerId: 'runner-test', environment: 'dev', projectId,
    state: 'ACTIVE', leaseVersion: 1, claimedAt: new Date(Date.now() - 31 * 60_000), bootId: 'boot' };
  const project: any = { _id: projectId, aiProjectId: ai, activeRunnerId: runner.runnerId, runnerLeaseVersion: 1 };
  t.mock.method(ProjectMetadata, 'findById', async () => ({ ...project, runnerActivityVersion: version, runnerLastGenerationActivityAt: lastGenerationActivity }));
  t.mock.method(RunnerInstance, 'find', () => ({ sort: () => ({ limit: async () => [runner] }) }));
  t.mock.method(RunnerInstance, 'updateOne', async () => ({ modifiedCount: 1 }));
  let transitions = 0;
  t.mock.method(RunnerInstance, 'findOneAndUpdate', async (_filter: any, update: any) => {
    transitions++; return { ...runner, ...update.$set };
  });
  t.mock.method(mongoose, 'startSession', async () => ({
    withTransaction: async (fn: () => Promise<void>) => fn(), endSession: async () => {},
  }));
  const reconciler: any = Object.assign(Object.create(RunnerReconciler.prototype), {
    environment: 'dev', assertLeader() {}, async publishState() {},
    provisioner: { async inspectProjectRunner() { return { serviceExists: true, secretExists: true,
      health: { projectId, bootId: 'boot' } }; } },
  });
  const reconcile = () => withRunnerLeadership(new AbortController().signal, () => reconciler.reconcileProjectLifecycle());
  forceConflict = true;
  await reconcile();
  assert.equal(transitions, 0, 'new activity wins the compare-and-swap race');
  assert.equal(draining, false);
  forceConflict = false;
  await second.refresh();
  const generation = createRunnerWorkLease(ai, 'active-request', 'generation');
  await generation.refresh();
  await reconcile();
  assert.equal(transitions, 0, 'a long-running build protects an expired runner');
  t.mock.timers.tick(15_000);
  await generation.release();
  assert.equal(lastGenerationActivity?.getTime(), Date.now(), 'idle clocks start at release');
  await reconcile();
  assert.equal(transitions, 0, 'an old prompt cannot retire the runner just after its build');
  t.mock.timers.tick(30 * 60_000);
  await second.refresh();
  await work.refresh();
  await work.release();
  await reconcile();
  assert.equal(transitions, 1, 'maintenance and an open tab cannot prolong the post-build window');
  assert.equal(draining, true);
  await assert.rejects(work.refresh(), /draining/);
  assert.equal((await getRunnerActivity('dev', ai)).work, 0, 'work cannot start behind a drain fence');
});
