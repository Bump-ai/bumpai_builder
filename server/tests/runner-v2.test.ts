import assert from 'node:assert/strict';
import { writePreviewManifest } from '../services/previewManifest.js';
import test from 'node:test';

test('verification and publishing preserve identical public manifest files, including explicit null', async () => {
  for (const content of ['null\n', '{"version":1,"projectId":"project"}\n']) {
    let writes = 0;
    const runner = { readFile: async () => content, writeFile: async () => { writes++; } };
    await writePreviewManifest(runner, 'project', 'public/bump-backend.json', content);
    await writePreviewManifest(runner, 'project', 'public/bump-backend.json', content);
    assert.equal(writes, 0, 'unchanged verification artifacts must not trigger Vite full-reload');
  }
});

test('changed, absent, and stale public proofs are still written and failures propagate', async () => {
  for (const existing of [undefined, '{"stale":true}\n']) {
    const writes: string[] = [];
    const runner = {
      readFile: async () => { if (existing === undefined) throw Error('missing'); return existing; },
      writeFile: async (_project: string, _filename: string, content: string) => { writes.push(content); },
    };
    await writePreviewManifest(runner, 'project', 'public/bump-backend.json', 'null\n');
    assert.deepEqual(writes, ['null\n'], 'a stale capability must still be revoked');
  }
  await assert.rejects(writePreviewManifest({ readFile: async () => { throw Error('missing'); },
    writeFile: async () => { throw Error('write failed'); } }, 'project', 'public/bump-backend.json', 'null\n'), /write failed/);
});
import { randomBytes } from 'node:crypto';
import { RunnerCredentialService } from '../services/runners/RunnerCredentialService.js';
import {
  assertRunnerTransition,
  calculateDevCapacity,
  planProductionWarmPool,
  selectReadyRunnersToShrink,
  type CapacityRunner,
  type ShrinkCandidate
} from '../services/runners/RunnerTypes.js';
import { sanitizeTransitionReason } from '../services/runners/RunnerRepository.js';
import { LeaderElector, type LeaseStore } from '../services/runners/LeaderElection.js';
import { buildRunnerSecret, buildRunnerService, type RunnerSpecInput } from '../services/runners/RunnerSpecBuilder.js';
import type { V1Lease } from '@kubernetes/client-node';
import { RUNNER_QUEUE_LIMIT } from '../services/runners/RunnerAdmissionPolicy.js';
import { getProjectsBucketName, getPublishedBucketName } from '../utils/runtimeStorageConfig.js';
import { getRunnerHeavyWorkLimit } from '../services/runners/RunnerPresenceService.js';
import { runnerPrivateBaseUrl } from '../services/runners/RunnerInternalUrl.js';
import { runnerServiceReadiness } from '../services/runners/RunnerProvisioner.js';

test('runner service readiness distinguishes pending from terminal revision failure', () => {
  assert.equal(runnerServiceReadiness({ status: { conditions: [{ type: 'Ready', status: 'True' }] } }), 'ready');
  assert.equal(runnerServiceReadiness({ status: { conditions: [{ type: 'Ready', status: 'Unknown', reason: 'Deploying' }] } }), 'pending');
  assert.equal(runnerServiceReadiness({ status: { conditions: [{ type: 'Ready', status: 'False', reason: 'RevisionFailed' }] } }), 'failed');
  assert.equal(runnerServiceReadiness({ status: { conditions: [{ type: 'Ready', status: 'False', message: 'Initial scale was never achieved' }] } }), 'failed');
});

test('runner control traffic targets the ready Knative revision private service', () => {
  assert.equal(
    runnerPrivateBaseUrl('bumpai-runners', 'runner-abc-00002'),
    'http://runner-abc-00002-private.bumpai-runners.svc.cluster.local'
  );
  assert.throws(() => runnerPrivateBaseUrl('bumpai-runners', undefined), /ready revision/);
  assert.throws(() => runnerPrivateBaseUrl('bumpai-runners', 'bad.name'), /DNS labels/);
});

test('heavy runner work concurrency is explicit and capped at one hundred', () => {
  const previous = process.env.RUNNER_HEAVY_WORK_LIMIT;
  try {
    process.env.RUNNER_HEAVY_WORK_LIMIT = '100';
    assert.equal(getRunnerHeavyWorkLimit(), 100);
    process.env.RUNNER_HEAVY_WORK_LIMIT = '101';
    assert.throws(() => getRunnerHeavyWorkLimit(), /between 1 and 100/);
  } finally {
    if (previous === undefined) delete process.env.RUNNER_HEAVY_WORK_LIMIT;
    else process.env.RUNNER_HEAVY_WORK_LIMIT = previous;
  }
});

test('durable queue admission limits are environment bound', () => {
  assert.deepEqual(RUNNER_QUEUE_LIMIT, { dev: 50, prod: 250 });
});

test('production storage configuration fails closed instead of falling back to DEV', () => {
  const previous = {
    NODE_ENV: process.env.NODE_ENV,
    GCP_BUCKET_NAME: process.env.GCP_BUCKET_NAME,
    GCP_PUBLISHED_BUCKET_NAME: process.env.GCP_PUBLISHED_BUCKET_NAME,
    PUBLISHED_BUCKET_NAME: process.env.PUBLISHED_BUCKET_NAME
  };
  try {
    Reflect.set(process.env, 'NODE_ENV', 'production');
    delete process.env.GCP_BUCKET_NAME;
    delete process.env.GCP_PUBLISHED_BUCKET_NAME;
    delete process.env.PUBLISHED_BUCKET_NAME;
    assert.throws(() => getProjectsBucketName(), /GCP_BUCKET_NAME must be configured/);
    assert.throws(() => getPublishedBucketName(), /GCP_PUBLISHED_BUCKET_NAME must be configured/);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('runner lifecycle rejects dirty return to READY and terminal resurrection', () => {
  assert.doesNotThrow(() => assertRunnerTransition('READY', 'CLAIMING'));
  assert.doesNotThrow(() => assertRunnerTransition('CLAIMING', 'RESTORING'));
  assert.throws(() => assertRunnerTransition('CLAIMING', 'READY'), /Illegal runner transition/);
  assert.throws(() => assertRunnerTransition('TERMINATED', 'PROVISIONING'), /Illegal runner transition/);
});

test('DEV dynamic warm target counts reservations and never exceeds ten', () => {
  const active: CapacityRunner[] = Array.from({ length: 8 }, () => ({ state: 'ACTIVE' as const }));
  const ready: CapacityRunner[] = Array.from({ length: 2 }, () => ({ state: 'READY' as const }));
  assert.deepEqual(calculateDevCapacity([...active, ...ready]), {
    projectCapacity: 8,
    desiredReady: 2,
    warmSupply: 2,
    capacityUsed: 10,
    toCreate: 0,
    capacityAvailable: 0
  });

  const ninePlusFailed = [
    ...Array.from({ length: 9 }, () => ({ state: 'ACTIVE' as const })),
    { state: 'FAILED' as const, capacityReservationActive: true }
  ];
  assert.equal(calculateDevCapacity(ninePlusFailed).toCreate, 0);
});

test('DEV race budget exposes only one reservation at nine used', () => {
  const runners: CapacityRunner[] = Array.from({ length: 9 }, () => ({ state: 'ACTIVE' as const }));
  const capacity = calculateDevCapacity(runners);
  assert.equal(capacity.capacityAvailable, 1);
  assert.equal(capacity.toCreate, 1);
});

test('production fills unused stable slots and replaces spare burst runners one at a time', () => {
  const active: CapacityRunner[] = Array.from({ length: 67 }, () => ({ state: 'ACTIVE', poolClass: 'burst', projectId: 'assigned' }));
  const spare: CapacityRunner[] = Array.from({ length: 10 }, () => ({ state: 'READY', poolClass: 'burst' }));
  const plan = (rows: CapacityRunner[]) => planProductionWarmPool(rows, calculateDevCapacity(rows, 10, 220));
  assert.equal(plan(active).stableToCreate, 10);
  assert.equal(plan([...active, ...spare]).stableToCreate, 1);
  assert.equal(plan([...active, ...spare, { state: 'WARMING', poolClass: 'stable' }]).toCreate, 0);
  const stable: CapacityRunner[] = Array.from({ length: 20 }, () => ({ state: 'ACTIVE', poolClass: 'stable', projectId: 'assigned' }));
  assert.equal(plan([...stable, ...spare]).toCreate, 0);
  assert.equal(plan(stable).stableToCreate, 0);
  assert.equal(plan(stable).toCreate, 10);
});

test('safe shrink selects exactly the oldest clean READY runners', () => {
  const base = {
    imageDigest: `sha256:${'a'.repeat(64)}`,
    templateVersion: 'v1',
    templateDigest: `sha256:${'b'.repeat(64)}`
  };
  const runners: ShrinkCandidate[] = [
    { ...base, runnerId: 'new', state: 'READY', readyAt: new Date('2026-01-03') },
    { ...base, runnerId: 'active', state: 'ACTIVE', readyAt: new Date('2026-01-01'), projectId: 'p1' },
    { ...base, runnerId: 'old', state: 'READY', readyAt: new Date('2026-01-01') },
    { ...base, runnerId: 'claimed', state: 'READY', readyAt: new Date('2025-01-01'), projectId: 'p2' },
    { ...base, runnerId: 'middle', state: 'READY', readyAt: new Date('2026-01-02') }
  ];
  assert.deepEqual(selectReadyRunnersToShrink(runners, 2).map((runner) => runner.runnerId), ['old', 'middle']);
  const mixed = runners.map(runner => ({ ...runner, poolClass: runner.runnerId === 'old' ? 'stable' as const : 'burst' as const }));
  assert.deepEqual(selectReadyRunnersToShrink(mixed, 2, undefined, true).map(runner => runner.runnerId), ['middle', 'new']);
});

test('runner credentials are AES-256-GCM fenced to runner and lease', () => {
  const key = randomBytes(32);
  const service = new RunnerCredentialService(() => key);
  const context = { environment: 'dev' as const, runnerId: 'runner-1', leaseVersion: 2, keyVersion: 'v1' };
  const plaintext = service.generateCredential();
  const encrypted = service.encrypt(plaintext, context);

  assert.equal(service.decrypt(encrypted, context), plaintext);
  assert.throws(
    () => service.decrypt(encrypted, { ...context, leaseVersion: 3 }),
    /authentication failed/
  );
  assert.throws(
    () => service.decrypt({ ...encrypted, credentialTag: randomBytes(16).toString('base64') }, context),
    /authentication failed/
  );
});

test('transition reasons redact secret-like error text', () => {
  assert.deepEqual(
    sanitizeTransitionReason({ code: 'AGENT_FAILED', message: 'Bearer token was rejected' }),
    { code: 'AGENT_FAILED', message: 'Sensitive error detail was redacted' }
  );
});

test('leader election acquires only an absent or expired lease', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date('2026-01-01T00:00:10Z') });
  let lease: V1Lease | null = {
    metadata: { name: 'runner-controller', namespace: 'bumpai-platform', resourceVersion: '1' },
    spec: {
      holderIdentity: 'other',
      leaseDurationSeconds: 15,
      renewTime: new Date('2026-01-01T00:00:00Z')
    }
  };
  const store: LeaseStore = {
    read: async () => lease,
    create: async (_namespace, value) => { lease = value; },
    replace: async (_namespace, _name, value) => { lease = value; }
  };
  const elector = new LeaderElector(store, {
    namespace: 'bumpai-platform', leaseName: 'runner-controller', identity: 'self'
  });
  t.after(() => elector.stop());

  assert.equal(await elector.tick(), false);
  assert.equal(elector.isLeader(), false);
  assert.equal(elector.isReady(new Date('2026-01-01T00:00:11Z').getTime()), true);
  t.mock.timers.tick(6000);
  assert.equal(await elector.tick(), true);
  assert.equal(elector.isLeader(), true);
  assert.equal(lease?.spec?.holderIdentity, 'self');
  assert.equal(String(lease?.spec?.renewTime), '2026-01-01T00:00:16.000000Z');
});

test('runner spec uses immutable image, fencing values and no service-account token', () => {
  const input: RunnerSpecInput = {
    runnerId: 'runner-abc',
    namespace: 'bumpai-runners',
    serviceName: 'runner-abc',
    secretName: 'runner-abc-control',
    imageRepository: 'us-central1-docker.pkg.dev/project/repo/vite-runner',
    imageDigest: `sha256:${'a'.repeat(64)}`,
    templateVersion: 'v7',
    templateDigest: `sha256:${'b'.repeat(64)}`,
    agentVersion: '2026.08.1',
    leaseVersion: 3,
    environment: 'dev',
    restoreBucket: 'bumpai-dev-projects',
    poolClass: 'stable',
    gatewayPublicKey: new RunnerCredentialService(() => Buffer.alloc(32)).deriveGatewayPublicKey('gateway-credential-value-that-is-long-enough')
  };
  const service = buildRunnerService(input);
  const secret = buildRunnerSecret(input, 'control-value');

  assert.equal(service.spec.template.spec.automountServiceAccountToken, false);
  assert.equal(service.spec.template.spec.containerConcurrency, 10);
  assert.equal(service.spec.template.spec.timeoutSeconds, 86400);
  assert.equal(service.spec.template.spec.responseStartTimeoutSeconds, 0);
  assert.equal(service.spec.template.spec.idleTimeoutSeconds, 0);
  assert.equal(service.spec.template.spec.dnsPolicy, 'None');
  assert.deepEqual(service.spec.template.spec.dnsConfig.nameservers, ['8.8.8.8', '8.8.4.4']);
  assert.deepEqual(service.spec.template.spec.dnsConfig.options, [{ name: 'ndots', value: '1' }]);
  assert.equal(service.spec.template.metadata.annotations['queue.sidecar.serving.knative.dev/memory-resource-request'], '64Mi');
  assert.equal(service.spec.template.metadata.annotations['queue.sidecar.serving.knative.dev/ephemeral-storage-resource-request'], '64Mi');
  const gateway = service.spec.template.spec.containers.find((container: any) => container.name === 'gateway');
  const runner = service.spec.template.spec.containers.find((container: any) => container.name === 'runner');
  assert.equal(gateway.image, `${input.imageRepository}@${input.imageDigest}`);
  assert.equal(gateway.env.some((item: any) => item.name === 'PORT'), false);
  assert.equal(gateway.env.find((item: any) => item.name === 'RUNNER_LEASE_VERSION').value, '3');
  assert.equal(gateway.volumeMounts[0].name, 'runner-control-credential');
  assert.equal(runner.env.find((item: any) => item.name === 'AGENT_TRUSTED_GATEWAY').value, 'loopback-v1');
  assert.equal(runner.env.find((item: any) => item.name === 'AGENT_INTERNAL_PORT').value, '3001');
  assert.equal(runner.env.some((item: any) => item.name === 'PORT'), false);
  assert.equal(runner.env.find((item: any) => item.name === 'AGENT_GATEWAY_PUBLIC_KEY').value, input.gatewayPublicKey);
  assert.equal(runner.env.some((item: any) => item.name === 'AGENT_SECRET'), false);
  assert.equal(runner.volumeMounts, undefined);
  assert.equal(runner.securityContext.runAsUser, 2000);
  assert.equal(secret.data['agent-secret'], Buffer.from('control-value').toString('base64'));
  assert.doesNotMatch(JSON.stringify(service), /control-value/);
});
