import express from 'express';
import { randomUUID } from 'node:crypto';
import { closeDB, connectDB } from './services/db.js';
import { LeaderElector, KubernetesLeaseStore } from './services/runners/LeaderElection.js';
import { RunnerAllocator } from './services/runners/RunnerAllocator.js';
import { ensureCapacityLedger } from './services/runners/RunnerCapacityPolicy.js';
import { RunnerProvisioner, type RunnerProvisionerConfig } from './services/runners/RunnerProvisioner.js';
import { RunnerReconciler } from './services/runners/RunnerReconciler.js';
import { RunnerRestoreService } from './services/runners/RunnerRestoreService.js';
import type { RunnerEnvironment } from './services/runners/RunnerTypes.js';
import Redis from 'ioredis';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for the runner controller`);
  return value;
}

function controllerEnvironment(): RunnerEnvironment {
  const value = required('BUMPAI_ENVIRONMENT').toLowerCase();
  if (value !== 'dev' && value !== 'prod') throw new Error('BUMPAI_ENVIRONMENT must be dev or prod');
  return value;
}

async function main(): Promise<void> {
  const environment = controllerEnvironment();
  const namespace = process.env.RUNNER_NAMESPACE || 'bumpai-runners';
  const controllerNamespace = process.env.CONTROLLER_NAMESPACE || 'bumpai-platform';
  const identity = `${process.env.HOSTNAME || 'runner-controller'}-${randomUUID().slice(0, 8)}`;
  const config: RunnerProvisionerConfig = {
    environment,
    namespace,
    imageRepository: required('RUNNER_IMAGE_REPOSITORY'),
    imageDigest: required('RUNNER_IMAGE_DIGEST'),
    templateVersion: process.env.RUNNER_TEMPLATE_VERSION || 'v1',
    templateDigest: required('RUNNER_TEMPLATE_DIGEST'),
    agentVersion: required('RUNNER_AGENT_VERSION'),
    restoreBucket: required('GCP_BUCKET_NAME')
  };

  // Fail before serving readiness if the dedicated encryption key is absent/invalid.
  required('RUNNER_CREDENTIAL_ENCRYPTION_KEY');
  required('REDIS_URI');
  await connectDB();
  await ensureCapacityLedger(environment);

  const provisioner = new RunnerProvisioner(config);
  const restore = new RunnerRestoreService(environment, config.restoreBucket);
  const allocator = new RunnerAllocator(environment, identity, config);
  const reconciler = new RunnerReconciler(environment, allocator, provisioner, restore);
  const elector: LeaderElector = new LeaderElector(new KubernetesLeaseStore(), {
    namespace: controllerNamespace,
    leaseName: `bumpai-runner-controller-${environment}`,
    identity,
    leaseDurationSeconds: 15,
    renewDeadlineSeconds: 5,
    retryPeriodMs: 1000,
    onStartedLeading: () => reconciler.setLeader(true, () => elector.isLeader()),
    onStoppedLeading: () => reconciler.setLeader(false)
  });

  reconciler.start();
  const wakeSubscriber = new Redis(required('REDIS_URI'), { maxRetriesPerRequest: 3 });
  await wakeSubscriber.subscribe(`runner:v2:${environment}:wake`);
  wakeSubscriber.on('message', (channel) => {
    if (channel === `runner:v2:${environment}:wake`) reconciler.wake();
  });
  wakeSubscriber.on('error', () => console.error('[RunnerController] Redis wake subscription error'));
  elector.start();

  const app = express();
  app.get('/healthz', (_request, response) => {
    const live = reconciler.health.isLive();
    response.status(live ? 200 : 503).json({ status: live ? 'ok' : 'reconciliation-stalled' });
  });
  app.get('/readyz', (_request, response) => {
    const leaseReady = elector.isReady();
    const ready = leaseReady && reconciler.health.isReady();
    response.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : !leaseReady ? 'lease-api-unavailable' : 'reconciliation-unhealthy',
      role: elector.isLeader() ? 'leader' : 'eligible-standby'
    });
  });
  app.get('/metrics', (_request, response) => {
    const metrics = reconciler.metrics;
    const labels = `{environment="${environment}"}`;
    const stateMetrics = Object.entries(metrics.runnerStates).map(
      ([state, count]) => `bumpai_runner_state_count{environment="${environment}",state="${state.toLowerCase()}"} ${count}`
    );
    response.type('text/plain').send([
      '# TYPE bumpai_runner_controller_leader gauge',
      `bumpai_runner_controller_leader${labels} ${elector.isLeader() ? 1 : 0}`,
      '# TYPE bumpai_runner_reconcile_total counter',
      `bumpai_runner_reconcile_total${labels} ${metrics.reconcileTotal}`,
      '# TYPE bumpai_runner_reconcile_failures_total counter',
      `bumpai_runner_reconcile_failures_total${labels} ${metrics.reconcileFailures}`,
      '# TYPE bumpai_runner_reconcile_duration_ms gauge',
      `bumpai_runner_reconcile_duration_ms${labels} ${metrics.lastReconcileDurationMs}`,
      '# TYPE bumpai_runner_reconcile_last_success_timestamp_seconds gauge',
      `bumpai_runner_reconcile_last_success_timestamp_seconds${labels} ${metrics.lastReconcileCompletedAt / 1000}`,
      '# TYPE bumpai_runner_queue_depth gauge',
      `bumpai_runner_queue_depth${labels} ${metrics.queueDepth}`,
      '# TYPE bumpai_runner_capacity_used gauge',
      `bumpai_runner_capacity_used${labels} ${metrics.capacityUsed}`,
      '# TYPE bumpai_runner_capacity_limit gauge',
      `bumpai_runner_capacity_limit${labels} ${metrics.capacityLimit}`,
      '# TYPE bumpai_runner_warm_supply gauge',
      `bumpai_runner_warm_supply${labels} ${metrics.warmSupply}`,
      '# TYPE bumpai_runner_state_count gauge',
      ...stateMetrics,
      ''
    ].join('\n'));
  });
  const server = app.listen(Number(process.env.PORT || 3001), '0.0.0.0');

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    reconciler.stop();
    await elector.stop();
    await wakeSubscriber.quit().catch(() => wakeSubscriber.disconnect());
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeDB();
  };
  process.once('SIGTERM', () => void shutdown().finally(() => process.exit(0)));
  process.once('SIGINT', () => void shutdown().finally(() => process.exit(0)));
}

main().catch(() => {
  console.error('[RunnerController] Fatal startup failure');
  process.exit(1);
});
