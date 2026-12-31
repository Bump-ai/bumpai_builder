import mongoose from 'mongoose';
import RunnerInstance from '../../models/RunnerInstance.mongoose.js';
import RunnerRequest from '../../models/RunnerRequest.mongoose.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { getCapacitySnapshot, reconcileCapacityLedger, RUNNER_CAPACITY_CONFIG } from './RunnerCapacityPolicy.js';
import type { RunnerAllocator } from './RunnerAllocator.js';
import type { RunnerProvisioner } from './RunnerProvisioner.js';
import type { RunnerRestoreService } from './RunnerRestoreService.js';
import { RUNNER_STATES, selectReadyRunnersToShrink, type RunnerEnvironment, type RunnerState, type ShrinkCandidate } from './RunnerTypes.js';
import { getRunnerActivity, publishRunnerStatus } from './RunnerPresenceService.js';
import { runnerIdleReason, RUNNER_DISCONNECT_GRACE_MS } from './RunnerIdlePolicy.js';
import { beginRunnerRecovery, sanitizeTransitionReason, transitionRunner } from './RunnerRepository.js';
import { Session } from '../../models.js';
import type { VerifiedCheckpoint } from '../checkpoints/create.js';
import { getVerifiedRestoreArtifact } from '../checkpoints/restoreArtifact.js';
import { reconcileRunnerAdmission, releaseRunnerAdmission } from './RunnerAdmissionPolicy.js';
import { assertRunnerLeadership, withRunnerLeadership } from './RunnerRequestContext.js';
import { RunnerControllerHealth } from './RunnerControllerHealth.js';

export interface RunnerReconcilerMetrics {
  reconcileTotal: number;
  reconcileFailures: number;
  lastReconcileStartedAt: number;
  lastReconcileCompletedAt: number;
  lastReconcileDurationMs: number;
  isLeader: boolean;
  queueDepth: number;
  capacityUsed: number;
  capacityLimit: number;
  warmSupply: number;
  runnerStates: Record<RunnerState, number>;
}

const DEFAULT_RUNNER_READINESS_TIMEOUT_MS = 5 * 60 * 1000;

function retryShouldBeLogged(attempt: number): boolean {
  return attempt === 1 || (attempt > 1 && (attempt & (attempt - 1)) === 0);
}

function runnerReadinessTimedOut(runner: any, now = Date.now()): boolean {
  const configured = Number(process.env.RUNNER_READINESS_TIMEOUT_MS || DEFAULT_RUNNER_READINESS_TIMEOUT_MS);
  if (!Number.isFinite(configured) || configured < 60_000) {
    throw new Error('RUNNER_READINESS_TIMEOUT_MS must be at least 60000');
  }
  const startedAt = runner.state === 'CLAIMING'
    ? runner.claimPreparedAt || runner.claimedAt || runner.updatedAt
    : runner.warmingAt || runner.createdAt;
  return Boolean(startedAt && now - new Date(startedAt).getTime() >= configured);
}

function logBoundedRunnerRetry(stage: string, runner: any, error: unknown): void {
  const attempt = Number(runner.retryCount || 0) + 1;
  if (!retryShouldBeLogged(attempt)) return;
  const detail = sanitizeTransitionReason({
    code: `${stage.toUpperCase()}_RETRY`,
    message: error instanceof Error ? error.message : 'Unknown runner reconciliation failure'
  });
  console.error('[RunnerController] Bounded runner retry', {
    stage,
    runnerId: runner.runnerId,
    state: runner.state,
    attempt,
    detail
  });
}

export class RunnerReconciler {
  private leader = false;
  private stopped = false;
  private running?: Promise<void>;
  private pending = false;
  private timer?: NodeJS.Timeout;
  private transitionTimer?: NodeJS.Timeout;
  private leadership?: AbortController;
  private isLeadershipCurrent?: () => boolean;
  readonly health = new RunnerControllerHealth();
  readonly metrics: RunnerReconcilerMetrics = {
    reconcileTotal: 0,
    reconcileFailures: 0,
    lastReconcileStartedAt: 0,
    lastReconcileCompletedAt: 0,
    lastReconcileDurationMs: 0,
    isLeader: false,
    queueDepth: 0,
    capacityUsed: 0,
    capacityLimit: 0,
    warmSupply: 0,
    runnerStates: Object.fromEntries(RUNNER_STATES.map((state) => [state, 0])) as Record<RunnerState, number>
  };

  constructor(
    private readonly environment: RunnerEnvironment,
    private readonly allocator: RunnerAllocator,
    private readonly provisioner: RunnerProvisioner,
    private readonly restoreService: RunnerRestoreService,
    private readonly fullScanIntervalMs = 30_000,
    private readonly transitionPollIntervalMs = 1_000
  ) {}

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => this.wake(), this.fullScanIntervalMs);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.transitionTimer) clearTimeout(this.transitionTimer);
    this.timer = undefined;
    this.transitionTimer = undefined;
    this.setLeader(false);
  }

  setLeader(value: boolean, isCurrent?: () => boolean): void {
    if (value && !this.leader) this.leadership = new AbortController();
    if (!value) this.leadership?.abort(new Error('Runner controller leadership lost'));
    this.isLeadershipCurrent = isCurrent;
    this.health.setLeader(value);
    this.leader = value;
    this.metrics.isLeader = value;
    if (!value && this.transitionTimer) {
      clearTimeout(this.transitionTimer);
      this.transitionTimer = undefined;
    }
    if (value) this.wake();
  }

  wake(): void {
    if (this.stopped || !this.leader) return;
    if (this.running) {
      this.pending = true;
      return;
    }
    this.running = this.runSingleFlight().finally(() => { this.running = undefined; });
  }

  async waitForIdle(): Promise<void> {
    await this.running;
  }

  private async runSingleFlight(): Promise<void> {
    do {
      this.pending = false;
      const started = Date.now();
      this.metrics.lastReconcileStartedAt = started;
      this.metrics.reconcileTotal += 1;
      const leadership = this.leadership!;
      const isCurrent = this.isLeadershipCurrent;
      this.health.start();
      let success = false;
      try {
        await withRunnerLeadership(leadership.signal, () => this.reconcileOnce(), isCurrent);
        leadership.signal.throwIfAborted();
        this.metrics.lastReconcileCompletedAt = Date.now();
        this.metrics.lastReconcileDurationMs = this.metrics.lastReconcileCompletedAt - started;
        success = true;
      } catch (error) {
        // Cancellation on normal leadership handoff is not a reconciliation failure.
        if (!leadership.signal.aborted) {
          this.metrics.reconcileFailures += 1;
          const detail = sanitizeTransitionReason({
            code: 'RECONCILE_FAILED',
            message: error instanceof Error ? error.message : 'Unknown reconciliation failure'
          });
          console.error('[RunnerController] Reconciliation failed; a bounded retry will run', detail);
        }
      } finally {
        this.health.finish(success);
      }
    } while (this.pending && this.leader && !this.stopped);
  }

  private assertLeader(): void {
    assertRunnerLeadership();
    if (!this.leader || this.stopped) throw new Error('Runner controller is not mutation leader');
    this.health.progress();
  }

  private async reconcileOnce(): Promise<void> {
    const stages = [
      () => reconcileCapacityLedger(this.environment),
      () => reconcileRunnerAdmission(this.environment),
      () => this.cleanupDisposableFailures(),
      () => this.cleanupProjectFailures(),
      () => this.cleanupKubernetesOrphans(),
      () => this.replaceStaleReadyRunners(),
      () => this.advanceWarmingAndClaims(),
      () => this.cleanupSupersededRevisions(),
      () => this.advanceRestores(),
      ...(this.environment === 'dev' ? [() => this.reconcileProjectLifecycle()] : []),
      () => this.cancelAbandonedBackgroundRequests(),
      () => this.allocateQueuedRequests(),
      () => this.shrinkExcessReady(),
      () => this.refillWarmSupply(),
      ...(this.environment === 'prod' ? [() => this.reconcileProjectLifecycle()] : []),
      () => this.refreshMetricsSnapshot()
    ];
    for (const stage of stages) {
      this.assertLeader();
      await stage();
    }
    this.assertLeader();
    if (this.metrics.runnerStates.WARMING > 0 || this.metrics.runnerStates.CLAIMING > 0) {
      this.scheduleTransitionWake();
    }
  }

  private scheduleTransitionWake(): void {
    if (this.stopped || !this.leader || this.transitionTimer) return;
    this.transitionTimer = setTimeout(() => {
      this.transitionTimer = undefined;
      this.wake();
    }, this.transitionPollIntervalMs);
    this.transitionTimer.unref?.();
  }

  private async refreshMetricsSnapshot(): Promise<void> {
    const [queueDepth, capacity, stateRows] = await Promise.all([
      RunnerRequest.countDocuments({ environment: this.environment, state: 'QUEUED' }),
      getCapacitySnapshot(this.environment),
      RunnerInstance.aggregate<{ _id: RunnerState; count: number }>([
        { $match: { environment: this.environment } },
        { $group: { _id: '$state', count: { $sum: 1 } } }
      ])
    ]);
    const runnerStates = Object.fromEntries(RUNNER_STATES.map((state) => [state, 0])) as Record<RunnerState, number>;
    for (const row of stateRows) {
      if (RUNNER_STATES.includes(row._id)) runnerStates[row._id] = row.count;
    }
    this.metrics.queueDepth = queueDepth;
    this.metrics.capacityUsed = capacity.capacityUsed;
    this.metrics.capacityLimit = RUNNER_CAPACITY_CONFIG[this.environment].hardLimit;
    this.metrics.warmSupply = capacity.warmSupply;
    this.metrics.runnerStates = runnerStates;
  }

  private async checkpointFromProject(project: any): Promise<VerifiedCheckpoint | null> {
    if (!project.lastCheckpointId || !project.checkpointGeneration || !project.checkpointChecksum ||
        !project.checkpointSizeBytes || !project.checkpointManifestGeneration) return null;
    return getVerifiedRestoreArtifact(project.userId, project.aiProjectId.toString(), project.lastCheckpointId);
  }

  private async cancelAbandonedBackgroundRequests(): Promise<void> {
    const queued = await RunnerRequest.find({ environment: this.environment, state: 'QUEUED', priority: { $lt: 100 },
      queuedAt: { $lt: new Date(Date.now() - 120_000) }, assignedRunnerId: { $exists: false },
    }).limit(50).lean();
    for (const request of queued) {
      this.assertLeader();
      const activity = await getRunnerActivity(this.environment, request.aiProjectId.toString());
      if (activity.presence || activity.work) continue;
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          const cancelled = await RunnerRequest.updateOne({ _id: request._id, state: 'QUEUED', priority: { $lt: 100 },
            assignedRunnerId: { $exists: false } }, { $set: { state: 'CANCELLED', expiresAt: new Date(Date.now() + 3600_000) } }, { session });
          if (cancelled.modifiedCount !== 1) return;
          await releaseRunnerAdmission(this.environment, session);
          await ProjectMetadata.updateOne({ _id: request.projectId, runnerStatus: 'queued', activeRunnerId: { $exists: false } },
            { $set: { runnerStatus: 'none' } }, { session });
        });
      } finally { await session.endSession(); }
    }
  }

  private async cleanupProjectFailures(): Promise<void> {
    const failed = await RunnerInstance.find({
      environment: this.environment,
      state: 'FAILED',
      projectId: { $exists: true }
    }).sort({ updatedAt: 1 }).limit(10);
    for (const runner of failed) {
      this.assertLeader();
      if (!await this.provisioner.setTrafficAllowed(runner.runnerId, false)) {
        throw new Error('Failed runner data plane could not be fenced');
      }
      const project = await ProjectMetadata.findById(runner.projectId);
      const checkpoint = project ? await this.checkpointFromProject(project) : null;
      if (!checkpoint) {
        await RunnerInstance.updateOne(
          { _id: runner._id, state: 'FAILED' },
          { $set: { lastErrorCode: 'FAILED_RUNNER_NO_CHECKPOINT', lastErrorMessage: 'Manual recovery is required because no verified checkpoint exists' } }
        );
        continue;
      }
      const draining = await transitionRunner(
        runner.runnerId,
        runner.environment,
        'FAILED',
        runner.leaseVersion,
        'DRAINING',
        { drainStartedAt: new Date(), terminationReason: 'failed-runner-recovery' }
      );
      const completed = await this.provisioner.terminateCheckpointedRunner(
        draining.runnerId,
        checkpoint,
        'failed-runner-latest-verified-checkpoint',
        false
      );
      await publishRunnerStatus(completed.sessionId, {
        requestId: completed.requestId,
        state: completed.state,
        reason: 'failed_runner_removed'
      }).catch(() => console.error('[RunnerController] Failed-runner status notification failed'));
    }
  }

  private async cleanupKubernetesOrphans(): Promise<void> {
    const liveRows = await RunnerInstance.find({
      environment: this.environment,
      state: { $ne: 'TERMINATED' },
      capacityReservationActive: true
    }).select('runnerId').lean();
    await this.provisioner.removeOrphanedKubernetesResources(new Set(liveRows.map((row) => row.runnerId)));
  }

  private async cleanupSupersededRevisions(): Promise<void> {
    const liveRows = await RunnerInstance.find({
      environment: this.environment,
      state: { $ne: 'TERMINATED' },
      capacityReservationActive: true
    }).select('runnerId revisionName').lean();
    await this.provisioner.removeSupersededRevisions(liveRows.map((runner) => ({
      runnerId: runner.runnerId,
      revisionName: runner.revisionName
    })));
  }

  private async publishState(runner: any, state: string, extra: Record<string, unknown> = {}): Promise<void> {
    if (!runner.runnerRequestId) return;
    const request = await RunnerRequest.findById(runner.runnerRequestId).select('sessionId requestId');
    if (!request) return;
    await publishRunnerStatus(request.sessionId, { requestId: request.requestId, state, ...extra });
  }

  // Runner IDs have separate lease fences. Keep checkpoint drains serial and
  // wait for all in-flight operations before handing control to the next stage.
  private async processIndependentRunners<T extends { state: string }>(
    runners: T[], process: (runner: T) => Promise<void>
  ): Promise<void> {
    const width = this.environment === 'prod' ? 4 : 1;
    let offset = 0;
    while (offset < runners.length) {
      const candidates = runners.slice(offset, offset + width);
      const drainIndex = candidates.findIndex(runner => runner.state === 'DRAINING');
      const batch = drainIndex < 0 ? candidates : candidates.slice(0, Math.max(1, drainIndex));
      const results = await Promise.allSettled(batch.map(process));
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
      }
      offset += batch.length;
    }
  }

  private async reconcileProjectLifecycle(): Promise<void> {
    const runners = await RunnerInstance.find({
      environment: this.environment,
      state: { $in: ['ACTIVE', 'IDLE', 'DRAINING'] },
      projectId: { $exists: true }
    }).sort({ updatedAt: 1 }).limit(250);
    const reconnectWindowMs = Number(process.env.RUNNER_RECONNECT_WINDOW_MS || RUNNER_DISCONNECT_GRACE_MS);
    if (!Number.isFinite(reconnectWindowMs) || reconnectWindowMs < 60_000) {
      throw new Error('RUNNER_RECONNECT_WINDOW_MS must be at least 60000');
    }

    await this.processIndependentRunners(runners, async runner => {
      this.assertLeader();
      try {
        if (runner.state === 'DRAINING') {
          await this.finishCheckpointedDrain(runner);
          return;
        }

        const project = await ProjectMetadata.findById(runner.projectId);
        if (!project) {
          await RunnerInstance.updateOne(
            { _id: runner._id, state: runner.state },
            { $set: { state: 'FAILED', lastErrorCode: 'PROJECT_MISSING', lastErrorMessage: 'Runner project metadata is missing' } }
          );
          return;
        }

        const inspection = await this.provisioner.inspectProjectRunner(runner.runnerId);
        const health = inspection.health;
        if (!inspection.serviceExists || !inspection.secretExists) {
          const recovering = await beginRunnerRecovery(
            runner.runnerId,
            runner.environment,
            runner.state as 'ACTIVE' | 'IDLE',
            runner.leaseVersion,
            runner.bootId || ''
          );
          if (recovering) await this.publishState(recovering, 'restoring', { reason: 'runner_resource_missing' });
          return;
        }
        if (health && health.projectId !== runner.projectId.toString()) {
          const recovering = await beginRunnerRecovery(
            runner.runnerId,
            runner.environment,
            runner.state as 'ACTIVE' | 'IDLE',
            runner.leaseVersion,
            runner.bootId || health.bootId || ''
          );
          if (recovering) await this.publishState(recovering, 'restoring', { reason: 'runner_project_fence_changed' });
          return;
        }
        if (health?.bootId && runner.bootId && health.bootId !== runner.bootId) {
          const recovering = await beginRunnerRecovery(
            runner.runnerId,
            runner.environment,
            runner.state as 'ACTIVE' | 'IDLE',
            runner.leaseVersion,
            runner.bootId
          );
          if (recovering) await this.publishState(recovering, 'restoring', { reason: 'runner_restarted' });
          return;
        }
        if (health) {
          await RunnerInstance.updateOne(
            { _id: runner._id, state: runner.state, leaseVersion: runner.leaseVersion },
            { $set: { lastHealthAt: new Date(), retryCount: 0,
              threadCount: Number.isSafeInteger(health.threadCount) && Number(health.threadCount) >= 0 ? health.threadCount : null } }
          );
        }

        const activity = await getRunnerActivity(this.environment, project.aiProjectId.toString());
        const reason = runnerIdleReason({
          now: Date.now(), ...activity, idleSince: activity.noEditorsSince || runner.idleSince,
          wakeAt: project.runnerWakeAt || runner.claimedAt || runner.activeAt || runner.createdAt,
          lastPromptAt: project.runnerLastPromptAt, lastGenerationActivityAt: project.runnerLastGenerationActivityAt,
          disconnectMs: reconnectWindowMs,
        });
        if (reason) {
          // Presence, prompt acceptance, and work acquisition all touch this
          // document. The transaction loses if any arrive after our snapshot.
          const transaction = await mongoose.startSession();
          let draining: any = null;
          try {
            await transaction.withTransaction(async () => {
              draining = null;
              const fenced = await ProjectMetadata.updateOne({
                _id: project._id, activeRunnerId: runner.runnerId, runnerLeaseVersion: runner.leaseVersion,
                runnerActivityVersion: project.runnerActivityVersion ? project.runnerActivityVersion : { $in: [0, null] },
                runnerStatus: { $ne: 'draining' },
              }, { $set: { runnerStatus: 'draining' }, $inc: { runnerActivityVersion: 1 } }, { session: transaction });
              if (fenced.modifiedCount !== 1) return;
              draining = await transitionRunner(runner.runnerId, runner.environment, runner.state,
                runner.leaseVersion, 'DRAINING',
                { drainStartedAt: new Date(), terminationReason: reason }, undefined, transaction);
            });
          } finally { await transaction.endSession(); }
          if (draining) await this.publishState(draining, 'draining', { reason });
          return;
        }
        if (runner.state === 'ACTIVE' && activity.presence + activity.work === 0) {
          const idled = await transitionRunner(
            runner.runnerId,
            runner.environment,
            'ACTIVE',
            runner.leaseVersion,
            'IDLE',
            { idleSince: new Date(), lastActivityAt: new Date() }
          );
          await ProjectMetadata.updateOne(
            { _id: project._id, activeRunnerId: runner.runnerId, runnerLeaseVersion: runner.leaseVersion },
            { $set: { runnerStatus: 'idle', lastRunnerActivityAt: new Date() } }
          );
          await this.publishState(idled, 'idle');
          return;
        }

        if (runner.state === 'IDLE' && activity.presence + activity.work > 0) {
          const active = await transitionRunner(
            runner.runnerId,
            runner.environment,
            'IDLE',
            runner.leaseVersion,
            'ACTIVE',
            { idleSince: null, lastActivityAt: new Date(), activeAt: new Date() }
          );
          await ProjectMetadata.updateOne(
            { _id: project._id, activeRunnerId: runner.runnerId, runnerLeaseVersion: runner.leaseVersion },
            { $set: { runnerStatus: 'active', lastRunnerActivityAt: new Date() } }
          );
          await this.publishState(active, 'active');
          return;
        }

      } catch (error) {
        assertRunnerLeadership();
        logBoundedRunnerRetry('project_lifecycle', runner, error);
        await RunnerInstance.updateOne(
          { _id: runner._id, state: { $in: ['ACTIVE', 'IDLE', 'DRAINING'] } },
          {
            $set: {
              lastErrorCode: 'PROJECT_LIFECYCLE_RETRY',
              lastErrorMessage: 'Project lifecycle reconciliation will be retried'
            },
            $inc: { retryCount: 1 }
          }
        );
      }
    });
  }

  private async finishCheckpointedDrain(runner: any): Promise<void> {
    const project = await ProjectMetadata.findById(runner.projectId);
    if (!project || !runner.drainStartedAt) throw new Error('Drain project metadata is incomplete');
    if (!await this.provisioner.setTrafficAllowed(runner.runnerId, false)) {
      throw new Error('Runner data plane could not be fenced before checkpointed drain');
    }
    if (runner.terminationReason === 'project-deleted') {
      await this.provisioner.terminateDeletedProjectRunner(runner.runnerId);
      return;
    }

    let checkpoint: VerifiedCheckpoint | null = null;
    const failedRecoveryDrain = runner.terminationReason === 'failed-runner-recovery';
    if (failedRecoveryDrain) checkpoint = await this.checkpointFromProject(project);
    if (!checkpoint) {
      // Compare current source even on retries. Unchanged source re-verifies the
      // existing archive after the drain fence without adding a history entry.
      // Import lazily to keep unrelated Redis clients out of controller startup.
      const { CheckpointService } = await import('../CheckpointService.js');
      this.assertLeader();
      const session = await Session.findOne({ projectMetadataId: project._id }).sort({ lastUpdated: -1 }).select('_id');
      checkpoint = await CheckpointService.createCheckpoint(
        project.userId,
        project._id.toString(),
        project.aiProjectId.toString(),
        session?._id.toString(),
        { closeCodeBatch: true }
      );
    }

    const completed = await this.provisioner.terminateCheckpointedRunner(
      runner.runnerId,
      checkpoint,
      failedRecoveryDrain ? 'failed-runner-latest-verified-checkpoint' : 'verified-idle-drain',
      !failedRecoveryDrain
    );
    await publishRunnerStatus(completed.sessionId, {
      requestId: completed.requestId,
      state: completed.state,
      reason: 'checkpointed_and_drained'
    });
  }

  private async cleanupDisposableFailures(): Promise<void> {
    const failed = await RunnerInstance.find({
      environment: this.environment,
      state: 'FAILED',
      projectId: { $exists: false }
    }).sort({ updatedAt: 1 }).limit(10);
    for (const runner of failed) {
      this.assertLeader();
      await this.provisioner.terminateDisposableRunner(runner.runnerId, 'failed-disposable-cleanup');
    }
  }

  private async replaceStaleReadyRunners(): Promise<void> {
    const desiredImage = process.env.RUNNER_IMAGE_DIGEST;
    const desiredTemplateVersion = process.env.RUNNER_TEMPLATE_VERSION || 'v1';
    const desiredTemplate = process.env.RUNNER_TEMPLATE_DIGEST;
    const stale = await RunnerInstance.find({
      environment: this.environment,
      state: 'READY',
      projectId: { $exists: false },
      $or: [
        { imageDigest: { $ne: desiredImage } },
        { templateVersion: { $ne: desiredTemplateVersion } },
        { templateDigest: { $ne: desiredTemplate } }
      ]
    }).sort({ readyAt: 1 }).limit(2);
    for (const runner of stale) {
      this.assertLeader();
      await this.provisioner.terminateDisposableRunner(runner.runnerId, 'immutable-version-replacement');
    }
  }

  private async advanceWarmingAndClaims(): Promise<void> {
    const candidates = await RunnerInstance.find({
      environment: this.environment,
      state: { $in: ['WARMING', 'CLAIMING'] }
    }).sort({ createdAt: 1 }).limit(20);

    await this.processIndependentRunners(candidates, async runner => {
      this.assertLeader();
      try {
        let progressed: boolean;
        if (runner.state === 'CLAIMING' && !runner.claimPreparedAt) {
          await this.provisioner.rotateClaimedRunner(runner.runnerId);
          progressed = true;
        } else {
          progressed = await this.provisioner.markReadyIfVerified(runner.runnerId);
        }
        if (!progressed && runnerReadinessTimedOut(runner)) {
          throw new Error(`${runner.state} readiness exceeded the bounded transition timeout`);
        }
      } catch (error) {
        assertRunnerLeadership();
        logBoundedRunnerRetry('readiness', runner, error);
        const retryUpdate: any = {
          $set: {
            lastErrorCode: 'READINESS_RETRY',
            lastErrorMessage: 'Runner readiness verification will be retried'
          },
          $inc: { retryCount: 1 }
        };
        // First claims keep lease version 1 and reuse the already-ready pod.
        // Only recovery rotations (lease > 1) need another credential/revision
        // rotation after a readiness failure.
        if (runner.state === 'CLAIMING' && runner.claimPreparedAt && runner.leaseVersion > 1) {
          retryUpdate.$unset = { claimPreparedAt: 1 };
        }
        const retry = await RunnerInstance.findOneAndUpdate(
          { _id: runner._id, state: runner.state, retryCount: { $lt: 8 } },
          retryUpdate,
          { new: true }
        );
        if (!retry && runner.state === 'CLAIMING') {
          await this.failClaimPreparation(runner);
        } else if (!retry && runner.state === 'WARMING') {
          await RunnerInstance.updateOne(
            { _id: runner._id, state: 'WARMING' },
            {
              $set: {
                state: 'FAILED',
                lastErrorCode: 'WARMING_FAILED',
                lastErrorMessage: 'Warm runner readiness retry budget was exhausted'
              }
            }
          );
        }
      }
    });
  }

  private async failClaimPreparation(runner: any): Promise<void> {
    if (!runner.projectId || !runner.runnerRequestId) return;
    const request = await RunnerRequest.findById(runner.runnerRequestId).select('sessionId requestId');
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const runnerResult = await RunnerInstance.updateOne(
          { _id: runner._id, state: 'CLAIMING', leaseVersion: runner.leaseVersion },
          {
            $set: {
              state: 'FAILED',
              lastErrorCode: 'CLAIM_PREPARE_FAILED',
              lastErrorMessage: 'Claim preparation retry budget was exhausted'
            },
            $unset: { projectId: 1, runnerRequestId: 1, leaseOwner: 1, leaseExpiresAt: 1, claimPreparedAt: 1 }
          },
          { session }
        );
        if (runnerResult.modifiedCount !== 1) throw new Error('Claim failure cleanup lost runner fence');
        await RunnerRequest.updateOne(
          { _id: runner.runnerRequestId, state: 'ALLOCATING', assignedRunnerId: runner.runnerId },
          {
            $set: {
              state: 'FAILED',
              failureCode: 'CLAIM_PREPARE_FAILED',
              failureMessage: 'Development environment allocation failed',
              expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
            }
          },
          { session }
        );
        await ProjectMetadata.updateOne(
          { _id: runner.projectId, activeRunnerId: runner.runnerId, runnerLeaseVersion: runner.leaseVersion },
          {
            $set: { runnerStatus: 'failed', lastRunnerActivityAt: new Date() },
            $unset: { activeRunnerId: 1, runnerLeaseVersion: 1 }
          },
          { session }
        );
      });
    } finally {
      await session.endSession();
    }
    if (request) {
      await publishRunnerStatus(request.sessionId, {
        requestId: request.requestId,
        state: 'failed',
        code: 'CLAIM_PREPARE_FAILED'
      }).catch(() => undefined);
    }
  }

  private async advanceRestores(): Promise<void> {
    const restoring = await RunnerInstance.find({ environment: this.environment, state: 'RESTORING' })
      .sort({ claimedAt: 1 }).limit(10);
    await this.processIndependentRunners(restoring, async runner => {
      this.assertLeader();
      try {
        await this.restoreService.restore(runner.runnerId);
      } catch {
        assertRunnerLeadership();
        const updated = await RunnerInstance.findOneAndUpdate(
          { _id: runner._id, state: 'RESTORING', retryCount: { $lt: 5 } },
          {
            $set: { lastErrorCode: 'RESTORE_RETRY', lastErrorMessage: 'Checkpoint restore will be retried' },
            $inc: { retryCount: 1 }
          },
          { new: true }
        );
        if (!updated) {
          await Promise.all([
            RunnerInstance.updateOne(
              { _id: runner._id, state: 'RESTORING' },
              { $set: { state: 'FAILED', lastErrorCode: 'RESTORE_RETRY_EXHAUSTED', lastErrorMessage: 'Checkpoint restore retry budget was exhausted' } }
            ),
            RunnerRequest.updateOne(
              { _id: runner.runnerRequestId, state: 'ALLOCATING' },
              {
                $set: {
                  state: 'FAILED',
                  failureCode: 'RESTORE_FAILED',
                  failureMessage: 'Development environment restore failed',
                  expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
                }
              }
            ),
            ProjectMetadata.updateOne(
              { _id: runner.projectId, activeRunnerId: runner.runnerId },
              { $set: { runnerStatus: 'failed' } }
            )
          ]);
        }
      }
    });
  }

  private async allocateQueuedRequests(): Promise<void> {
    const concurrency = RUNNER_CAPACITY_CONFIG[this.environment].provisionConcurrency;
    for (let index = 0; index < concurrency; index += 1) {
      this.assertLeader();
      const result = await this.allocator.allocateOne();
      if (result !== 'allocated') break;
    }
  }

  private async shrinkExcessReady(): Promise<void> {
    const capacity = await getCapacitySnapshot(this.environment);
    const excess = Math.max(0, capacity.warmSupply - capacity.desiredReady);
    if (excess === 0) return;

    const ready = await RunnerInstance.find({
      environment: this.environment,
      state: 'READY',
      projectId: { $exists: false },
      runnerRequestId: { $exists: false }
    }).select('runnerId state poolClass projectId runnerRequestId readyAt imageDigest templateVersion templateDigest').lean();
    const removable = this.environment === 'prod' ? Math.min(excess, Math.max(0, ready.length - capacity.desiredReady)) : excess;
    const selected = selectReadyRunnersToShrink(ready as ShrinkCandidate[], removable, undefined, this.environment === 'prod');
    for (const runner of selected) {
      this.assertLeader();
      await this.provisioner.terminateDisposableRunner(runner.runnerId, 'dynamic-warm-shrink');
    }
  }

  private async refillWarmSupply(): Promise<void> {
    const capacity = await getCapacitySnapshot(this.environment);
    const toCreate = Math.min(capacity.toCreate, RUNNER_CAPACITY_CONFIG[this.environment].provisionConcurrency);
    for (let index = 0; index < toCreate; index += 1) {
      this.assertLeader();
      const poolClass = index < capacity.stableToCreate ? 'stable' : 'burst';
      const created = await this.provisioner.provisionWarmRunner(poolClass);
      if (!created) break;
    }
  }
}
