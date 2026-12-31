import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createServer, type RequestListener } from 'node:http';
import { once } from 'node:events';
import { CustomObjectsApi, KubeConfig, type V1Lease } from '@kubernetes/client-node';
import { LeaderElector, type LeaseStore } from '../services/runners/LeaderElection.js';
import { RunnerControllerHealth } from '../services/runners/RunnerControllerHealth.js';
import { RunnerKubernetesClient } from '../services/runners/RunnerKubernetesClient.js';
import { RunnerReconciler } from '../services/runners/RunnerReconciler.js';
import { assertRunnerLeadership, kubernetesRequestOptions, withRunnerLeadership } from '../services/runners/RunnerRequestContext.js';
import mongoose from 'mongoose';
import RunnerRequest from '../models/RunnerRequest.mongoose.js';
import RunnerInstance from '../models/RunnerInstance.mongoose.js';
import RunnerAdmission from '../models/RunnerAdmission.mongoose.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { RunnerAllocator } from '../services/runners/RunnerAllocator.js';
import { claimOldestReadyRunner, retargetQueuedRunnerRequest } from '../services/runners/RunnerRepository.js';
import type { RunnerCompatibility } from '../services/runners/RunnerTypes.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function leaseStore() {
  let lease: V1Lease | null = null;
  const store: LeaseStore = {
    read: async () => lease,
    create: async (_namespace, value) => { lease = value; },
    replace: async (_namespace, _name, value) => { lease = value; }
  };
  return { store, current: () => lease };
}

const options = { namespace: 'test', leaseName: 'test', identity: 'self' };

test('runner work overlaps only across independent production projects and drains stay exclusive', async () => {
  const rows = ['ACTIVE', 'ACTIVE', 'DRAINING', 'RESTORING', 'RESTORING', 'RESTORING', 'RESTORING', 'RESTORING'].map(state => ({ state }));
  for (const environment of ['dev', 'prod'] as const) {
    const reconciler = new RunnerReconciler(environment, {} as never, {} as never, {} as never);
    let active = 0, peak = 0, completed = 0, draining = false;
    await reconciler['processIndependentRunners'](rows, async runner => {
      assert.equal(draining, false);
      if (runner.state === 'DRAINING') {
        assert.equal(active, 0);
        draining = true;
      }
      active++;
      peak = Math.max(active, peak);
      await new Promise<void>(resolve => setImmediate(resolve));
      active--;
      completed++;
      if (runner.state === 'DRAINING') draining = false;
    });
    assert.equal(peak, environment === 'prod' ? 4 : 1);
    assert.equal(completed, rows.length);
  }
});

test('watchdog demotes a leader during a hung read and rejects its late response', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const { store, current } = leaseStore();
  let stopped = 0;
  const elector = new LeaderElector(store, { ...options, onStoppedLeading: () => { stopped++; } });
  t.after(() => elector.stop());
  await elector.tick();
  const read = deferred<V1Lease | null>();
  t.mock.method(store, 'read', () => read.promise);
  t.mock.timers.tick(1000);
  const pending = elector.tick();
  const rejection = assert.rejects(pending, /leadership expired/);
  t.mock.timers.tick(4000);
  assert.equal(stopped, 1, 'watchdog runs independently of the request');
  assert.equal(elector.isLeader(), false);
  read.resolve(current());
  await rejection;
  assert.equal(elector.isLeader(), false, 'late success cannot resurrect expired leadership');
});

test('elapsed wall time fences a leader before a delayed watchdog or rejection', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const { store } = leaseStore();
  let stopped = 0;
  const elector = new LeaderElector(store, { ...options, onStoppedLeading: () => { stopped++; } });
  t.after(() => elector.stop());
  await elector.tick();
  const read = deferred<V1Lease | null>();
  t.mock.method(store, 'read', () => read.promise);
  const pending = elector.tick();
  const rejection = assert.rejects(pending, /delayed timeout/);
  // setTime changes Date without running timers, like an event-loop pause.
  t.mock.timers.setTime(1_020_000);
  read.reject(new Error('delayed timeout'));
  await rejection;
  assert.equal(stopped, 1, 'catch must use current time, not tick-start time');
  assert.equal(elector.isLeader(), false);
});

test('leadership accessor fences work even before the watchdog is scheduled', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const { store } = leaseStore();
  let stopped = 0;
  const elector = new LeaderElector(store, { ...options, onStoppedLeading: () => { stopped++; } });
  t.after(() => elector.stop());
  await elector.tick();
  t.mock.timers.setTime(1_006_000);
  assert.equal(elector.isLeader(), false);
  assert.equal(stopped, 1);
});

test('healthy renewals rearm the watchdog without leadership churn', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const { store } = leaseStore();
  let starts = 0;
  const elector = new LeaderElector(store, { ...options, onStartedLeading: () => { starts++; } });
  t.after(() => elector.stop());
  await elector.tick();
  for (let index = 0; index < 20; index++) {
    t.mock.timers.tick(1000);
    assert.equal(await elector.tick(), true);
  }
  assert.equal(elector.isLeader(), true);
  assert.equal(starts, 1);
});

test('late acquisition and shutdown cannot start leadership', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const { store } = leaseStore();
  const create = deferred<void>();
  t.mock.method(store, 'create', () => create.promise);
  const elector = new LeaderElector(store, options);
  const pending = elector.tick();
  await Promise.resolve();
  t.mock.timers.tick(6000);
  create.resolve();
  assert.equal(await pending, false);
  assert.equal(elector.isLeader(), false);
  await elector.stop();
  assert.equal(await elector.tick(), false);
});

test('shutdown aborts an in-flight acquisition even before becoming leader', async (t) => {
  const { store } = leaseStore();
  const read = deferred<V1Lease | null>();
  let signal: AbortSignal | undefined;
  t.mock.method(store, 'read', (_namespace: string, _name: string, value?: AbortSignal) => {
    signal = value;
    return read.promise;
  });
  const elector = new LeaderElector(store, options);
  const pending = elector.tick();
  const rejection = assert.rejects(pending, /stopped/);
  await elector.stop();
  assert.equal(signal?.aborted, true);
  read.resolve(null);
  await rejection;
  assert.equal(elector.isLeader(), false);
});

async function localApi(t: { after: (fn: () => Promise<void>) => void }, listener: RequestListener) {
  const server = createServer(listener);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const config = new KubeConfig();
  config.loadFromClusterAndUser({ name: 'test', server: `http://127.0.0.1:${address.port}`, skipTLSVerify: true }, { name: 'test' });
  return config;
}

for (const phase of ['headers', 'body']) {
  test(`Kubernetes request deadline aborts a stalled response ${phase}`, async (t) => {
    let requests = 0;
    const config = await localApi(t, (_request, response) => {
      requests++;
      if (phase === 'body') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.write('{"items":[');
      }
    });
    const client = config.makeApiClient(CustomObjectsApi);
    // Allow the client to reach the loopback server on a busy development
    // machine; this tests aborting a stalled response, not dispatch within 100ms.
    await assert.rejects(client.listNamespacedCustomObject({
      group: 'serving.knative.dev', version: 'v1', namespace: 'test', plural: 'services'
    }, kubernetesRequestOptions(1000)), /abort/i);
    assert.equal(requests, 1);
  });
}

test('leadership loss cancels a resource write without replaying it', async (t) => {
  const leadership = new AbortController();
  let requests = 0;
  const config = await localApi(t, () => {
    requests++;
    leadership.abort(new Error('leadership lost'));
  });
  const client = new RunnerKubernetesClient(config);
  await assert.rejects(withRunnerLeadership(leadership.signal, () => client.ensureService(
    'test', { metadata: { name: 'runner-test' } }, 'runner-test'
  )), /leadership lost/i);
  assert.equal(requests, 1, 'ambiguous writes must not be retried automatically');
  await assert.rejects(withRunnerLeadership(leadership.signal, () => client.listManagedServices('test')), /leadership lost/);
  assert.equal(requests, 1, 'cancelled work cannot issue follow-up requests');
});

test('a cancelled scan stays cancelled after leadership reacquisition and never overlaps its replacement', async (t) => {
  const reconciler = new RunnerReconciler('prod', {} as never, {} as never, {} as never);
  t.after(() => reconciler.stop());
  const unblock = deferred<void>();
  let calls = 0;
  let active = 0;
  let maxActive = 0;
  let oldWorkCancelled = false;
  t.mock.method(reconciler as any, 'reconcileOnce', async () => {
    calls++;
    active++;
    maxActive = Math.max(maxActive, active);
    try {
      if (calls === 1) {
        await unblock.promise;
        assert.throws(() => assertRunnerLeadership(), /leadership lost/);
        oldWorkCancelled = true;
        assertRunnerLeadership();
      }
      assertRunnerLeadership();
    } finally { active--; }
  });
  reconciler.setLeader(true);
  reconciler.setLeader(false);
  reconciler.setLeader(true);
  unblock.resolve();
  await reconciler.waitForIdle();
  assert.equal(oldWorkCancelled, true);
  assert.equal(calls, 2);
  assert.equal(maxActive, 1);
  assert.equal(reconciler.metrics.reconcileFailures, 0);
  assert.ok(reconciler.metrics.lastReconcileCompletedAt > 0);
});

test('health detects stalled scans but allows long scans with progress and idle standbys', () => {
  const health = new RunnerControllerHealth(1000);
  assert.equal(health.isLive(100_000), true);
  assert.equal(health.isReady(100_000), true);
  health.setLeader(true, 100_000);
  health.start(100_000);
  health.progress(100_900);
  health.progress(101_800);
  assert.equal(health.isLive(102_000), true);
  assert.equal(health.isReady(102_000), true);
  assert.equal(health.isLive(102_800), false);
  health.setLeader(false, 102_800);
  assert.equal(health.isLive(102_800), false, 'hung old work on a standby still needs recovery');
  health.finish(false, 102_900);
  assert.equal(health.isLive(200_000), true);
});

test('repeated failures fail readiness without restart churn and recover after success', () => {
  const health = new RunnerControllerHealth(1000);
  health.setLeader(true, 100_000);
  health.start(100_000);
  health.finish(false, 100_100);
  health.start(100_800);
  health.finish(false, 100_900);
  health.start(101_200);
  assert.equal(health.isReady(101_200), false);
  assert.equal(health.isLive(101_200), true);
  health.finish(true, 101_300);
  assert.equal(health.isReady(101_300), true);
  assert.equal(health.isLive(102_301), false, 'a leader that stops scheduling scans must be detected');
});

const oldRelease: RunnerCompatibility = {
  imageDigest: `sha256:${'a'.repeat(64)}`, templateVersion: 'v1', templateDigest: `sha256:${'b'.repeat(64)}`
};
const newRelease: RunnerCompatibility = {
  imageDigest: `sha256:${'c'.repeat(64)}`, templateVersion: 'v2', templateDigest: `sha256:${'d'.repeat(64)}`
};

type AllocationRecord = Record<string, any>;

function queuedRequest(id: string, compatibility = oldRelease, extra: AllocationRecord = {}): AllocationRecord {
  return {
    _id: id, requestId: id, projectId: `project-${id}`, environment: 'dev', runnerType: 'vite',
    state: 'QUEUED', sessionId: `session-${id}`, userId: 'original-user', workspaceId: 'original-workspace',
    requestedImageDigest: compatibility.imageDigest,
    requestedTemplateVersion: compatibility.templateVersion,
    requestedTemplateDigest: compatibility.templateDigest,
    priority: 100, queuedAt: 1000, attempts: 0, ...extra
  };
}

function readyRunner(id: string, compatibility = newRelease, extra: AllocationRecord = {}): AllocationRecord {
  return {
    runnerId: id, environment: 'dev', runnerType: 'vite', state: 'READY', readyAt: 1000,
    leaseVersion: 1, ...compatibility, ...extra
  };
}

// Exercise the allocator and real repository functions with an isolated model
// store. Transaction rollback and Mongo predicates are applied to the records;
// tests assert ownership/results rather than matching generated query strings.
function allocationStore(t: TestContext, requests: AllocationRecord[], runners: AllocationRecord[]) {
  const state = {
    requests: structuredClone(requests), runners: structuredClone(runners),
    projects: requests.map(request => ({
      _id: request.projectId, userId: 'project-owner', lastCheckpointId: 'verified-checkpoint',
      checkpointChecksum: 'unchanged-checksum', sourceBundle: 'original-source'
    })),
    admissions: [{ environment: 'dev', admitted: requests.length, hardLimit: 50 }],
    beforeTransaction: undefined as (() => void) | undefined
  };
  const matches = (row: AllocationRecord, filter: AllocationRecord): boolean =>
    Object.entries(filter).every(([key, expected]) => {
      if (expected && typeof expected === 'object') {
        if ('$exists' in expected) return (row[key] !== undefined) === expected.$exists;
        if ('$in' in expected) return expected.$in.includes(row[key]);
        if ('$ne' in expected) return row[key] !== expected.$ne;
        if ('$gt' in expected) return row[key] > expected.$gt;
      }
      return row[key] === expected;
    });
  const mutate = (row: AllocationRecord, update: AllocationRecord) => {
    Object.assign(row, update.$set || {});
    for (const key of Object.keys(update.$unset || {})) delete row[key];
    for (const [key, value] of Object.entries(update.$inc || {})) row[key] = (row[key] || 0) + Number(value);
  };
  const query = (read: () => any) => {
    let order: AllocationRecord = {};
    let maximum = Infinity;
    const result: any = {
      sort(value: AllocationRecord) { order = value; return result; },
      limit(value: number) { maximum = value; return result; },
      select() { return result; }, maxTimeMS() { return result; }, lean() { return result; }, session() { return result; },
      then(resolve: (value: any) => void, reject: (error: Error) => void) {
        return Promise.resolve().then(() => {
          const value = read();
          if (!Array.isArray(value)) return value;
          return value.sort((left, right) => {
            for (const [key, direction] of Object.entries(order)) {
              if (left[key] !== right[key]) return (left[key] < right[key] ? -1 : 1) * Number(direction);
            }
            return 0;
          }).slice(0, maximum);
        }).then(resolve, reject);
      }
    };
    return result;
  };
  for (const [model, key] of [
    [RunnerRequest, 'requests'], [RunnerInstance, 'runners'],
    [RunnerAdmission, 'admissions'], [ProjectMetadata, 'projects']
  ] as const) {
    t.mock.method(model, 'find', (filter: AllocationRecord) => query(() =>
      structuredClone(state[key].filter(row => matches(row, filter)))));
    t.mock.method(model, 'exists', (filter: AllocationRecord) => query(() =>
      state[key].some(row => matches(row, filter))));
    t.mock.method(model, 'countDocuments', (filter: AllocationRecord) => query(() =>
      state[key].filter(row => matches(row, filter)).length));
    t.mock.method(model, 'findOneAndUpdate', async (filter: AllocationRecord, update: AllocationRecord) => {
      const row = state[key].find(row => matches(row, filter));
      if (!row) return null;
      mutate(row, update);
      return structuredClone(row);
    });
    t.mock.method(model, 'updateOne', async (filter: AllocationRecord, update: AllocationRecord) => {
      const row = state[key].find(row => matches(row, filter));
      if (!row) return { modifiedCount: 0, matchedCount: 0 };
      mutate(row, update);
      return { modifiedCount: 1, matchedCount: 1 };
    });
  }
  t.mock.method(mongoose, 'startSession', async () => ({
    withTransaction: async (work: () => Promise<void>) => {
      state.beforeTransaction?.();
      const snapshot = structuredClone({ requests: state.requests, runners: state.runners,
        projects: state.projects, admissions: state.admissions });
      try { await work(); }
      catch (error) { Object.assign(state, snapshot); throw error; }
    },
    endSession: async () => undefined
  }));
  const previousRedisUri = process.env.REDIS_URI;
  delete process.env.REDIS_URI;
  t.after(() => {
    if (previousRedisUri === undefined) delete process.env.REDIS_URI;
    else process.env.REDIS_URI = previousRedisUri;
  });
  t.mock.method(console, 'error', () => undefined);
  return state;
}

for (const [direction, from, to] of [
  ['rollout', oldRelease, newRelease], ['rollback', newRelease, oldRelease]
] as const) {
  test(`${direction} assigns a queued request to the current release without losing its project or session`, async (t) => {
    const request = queuedRequest('queued', from);
    const state = allocationStore(t, [request], [readyRunner('ready', to)]);
    const allocator = new RunnerAllocator('dev', 'controller', to);
    assert.equal(await allocator.allocateOne(), 'allocated');
    const allocated = state.requests[0];
    assert.equal(allocated.requestedImageDigest, to.imageDigest);
    assert.equal(allocated.requestedTemplateVersion, to.templateVersion);
    assert.equal(allocated.requestedTemplateDigest, to.templateDigest);
    assert.equal(allocated.state, 'ALLOCATING');
    for (const key of ['_id', 'requestId', 'projectId', 'sessionId', 'userId', 'workspaceId', 'priority', 'queuedAt']) {
      assert.equal(allocated[key], request[key], key);
    }
    assert.equal(state.runners[0].state, 'CLAIMING');
    assert.equal(state.runners[0].leaseVersion, 1, 'keep the warm runner in place');
    assert.equal(state.admissions[0].admitted, 0, 'release admission exactly once');
    assert.equal(state.projects[0].lastCheckpointId, 'verified-checkpoint');
    assert.equal(state.projects[0].checkpointChecksum, 'unchanged-checksum');
    assert.equal(state.projects[0].sourceBundle, 'original-source');
  });
}

test('an unsupported queue head does not block a later request with compatible READY supply', async (t) => {
  const blocked = queuedRequest('mobile-first', oldRelease, { runnerType: 'mobile', queuedAt: 1 });
  const state = allocationStore(t, [blocked, queuedRequest('vite-next')], [readyRunner('vite-ready')]);
  assert.equal(await new RunnerAllocator('dev', 'controller', newRelease).allocateOne(), 'allocated');
  assert.deepEqual(state.requests[0], blocked, 'do not rewrite another runner type');
  assert.equal(state.requests[1].state, 'ALLOCATING');
});

test('retargeting waits for new READY supply without taking ownership or touching assigned requests', async (t) => {
  const assigned = queuedRequest('assigned', oldRelease, { state: 'ALLOCATING', assignedRunnerId: 'active' });
  const ready = queuedRequest('live', oldRelease, { state: 'READY', assignedRunnerId: 'existing' });
  const inconsistent = queuedRequest('attached-queue', oldRelease, { assignedRunnerId: 'attached' });
  const active = readyRunner('active', oldRelease, { state: 'ACTIVE', projectId: assigned.projectId });
  const state = allocationStore(t, [queuedRequest('queued'), assigned, ready, inconsistent], [active]);
  assert.equal(await new RunnerAllocator('dev', 'controller', newRelease).allocateOne(), 'no-ready-runner');
  assert.equal(state.requests[0].state, 'QUEUED');
  assert.equal(state.requests[0].requestedImageDigest, newRelease.imageDigest);
  assert.equal(state.requests[0].assignedRunnerId, undefined);
  assert.deepEqual(state.requests.slice(1), [assigned, ready, inconsistent]);
  assert.deepEqual(state.runners, [active]);
  assert.equal(state.admissions[0].admitted, 4);
});

test('retarget compare-and-swap rejects assignment, cancellation, and another release winning the race', async (t) => {
  const changes = [
    { state: 'ALLOCATING', assignedRunnerId: 'winner' },
    { state: 'CANCELLED' }, { assignedRunnerId: 'attached' },
    { requestedImageDigest: newRelease.imageDigest }
  ];
  const originals = changes.map((_change, index) => queuedRequest(`race-${index}`));
  const state = allocationStore(t, originals.map((request, index) => ({ ...request, ...changes[index] })), []);
  const before = structuredClone(state.requests);
  for (const original of originals) {
    assert.equal(await retargetQueuedRunnerRequest(original as never, newRelease), null);
    assert.deepEqual(state.requests, before);
  }
});

test('forty retained editor leases leave room for one hundred production build claims', async (t) => {
  const existing = Array.from({ length: 139 }, (_, i) => readyRunner(String(i), newRelease, {
    environment: 'prod', state: 'ACTIVE', projectId: 'retained-' + i,
    ...(i >= 40 ? { claimedForBuild: true } : {})
  }));
  const editor = queuedRequest('editor', newRelease, { environment: 'prod', priority: 10 });
  const build = queuedRequest('build', newRelease, { environment: 'prod', priority: 200 });
  const state = allocationStore(t, [editor], [...existing, readyRunner('warm', newRelease, { environment: 'prod' })]);
  Object.assign(state.admissions[0], { environment: 'prod', hardLimit: 250, admitted: 2 });
  const allocator = new RunnerAllocator('prod', 'leader', newRelease);
  assert.equal(await allocator.allocateOne(), 'capacity-reached');
  state.requests.push(build);
  state.projects.push({ ...state.projects[0], _id: build.projectId });
  assert.equal(await allocator.allocateOne(), 'allocated');
  assert.equal(state.runners.find(r => r.runnerId === 'warm')?.claimedForBuild, true);
  assert.equal(state.requests[0].state, 'QUEUED');
  assert.equal(await allocator.allocateOne(), 'capacity-reached');
});

test('claim rechecks release compatibility after selection and leaves available runners untouched', async (t) => {
  const request = queuedRequest('race', newRelease);
  const runner = readyRunner('available', oldRelease);
  const state = allocationStore(t, [request], [runner]);
  assert.equal(await claimOldestReadyRunner({
    environment: 'dev', runnerType: 'vite', ...oldRelease,
    projectId: request.projectId, requestId: request._id, controllerId: 'stale-controller',
    leaseExpiresAt: new Date(Date.now() + 60_000)
  }), null);
  assert.deepEqual(state.requests, [request]);
  assert.deepEqual(state.runners, [runner]);
  assert.equal(state.admissions[0].admitted, 1);
});

test('claim cancellation during candidate selection lets the next queued project proceed', async (t) => {
  const state = allocationStore(t, [queuedRequest('first', newRelease), queuedRequest('second', newRelease)], [readyRunner('ready')]);
  let transactions = 0;
  state.beforeTransaction = () => {
    if (++transactions === 1) state.requests[0].state = 'CANCELLED';
  };
  assert.equal(await new RunnerAllocator('dev', 'controller', newRelease).allocateOne(), 'allocated');
  assert.equal(state.requests[0].state, 'CANCELLED');
  assert.equal(state.requests[1].assignedRunnerId, 'ready');
});

test('leadership loss fences queued retargeting before any write', async (t) => {
  const request = queuedRequest('queued');
  const state = allocationStore(t, [request], []);
  const leadership = new AbortController();
  leadership.abort(new Error('leadership lost'));
  await assert.rejects(withRunnerLeadership(leadership.signal, () =>
    retargetQueuedRunnerRequest(request as never, newRelease)), /leadership lost/);
  assert.deepEqual(state.requests, [request]);
});
