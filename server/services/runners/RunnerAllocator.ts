import type { Types } from 'mongoose';
import RunnerInstance from '../../models/RunnerInstance.mongoose.js';
import RunnerRequest from '../../models/RunnerRequest.mongoose.js';
import { RUNNER_CAPACITY_CONFIG } from './RunnerCapacityPolicy.js';
import { BUILD_REQUEST_PRIORITY, RUNNER_QUEUE_LIMIT } from './RunnerAdmissionPolicy.js';
import { claimOldestReadyRunner, retargetQueuedRunnerRequest } from './RunnerRepository.js';
import type { RunnerCompatibility, RunnerEnvironment } from './RunnerTypes.js';
import { publishRunnerStatus } from './RunnerPresenceService.js';
import { assertRunnerLeadership } from './RunnerRequestContext.js';

export type AllocationResult = 'allocated' | 'no-request' | 'capacity-reached' | 'no-ready-runner';

export class RunnerAllocator {
  constructor(
    private readonly environment: RunnerEnvironment,
    private readonly controllerId: string,
    private readonly compatibility: RunnerCompatibility
  ) {}

  async allocateOne(): Promise<AllocationResult> {
    assertRunnerLeadership();
    const requests = await RunnerRequest.find({
      environment: this.environment, state: 'QUEUED', assignedRunnerId: { $exists: false }
    }).sort({ priority: -1, queuedAt: 1, requestId: 1 })
      .limit(RUNNER_QUEUE_LIMIT[this.environment]).maxTimeMS(3000).lean();
    if (requests.length === 0) return 'no-request';

    const policy = RUNNER_CAPACITY_CONFIG[this.environment];
    const assignedFilter = {
      environment: this.environment,
      projectId: { $exists: true },
      state: { $in: ['CLAIMING', 'RESTORING', 'ACTIVE', 'IDLE', 'DRAINING'] }
    };
    const occupied = await RunnerInstance.countDocuments(assignedFilter).maxTimeMS(3000);
    if (occupied >= policy.activeAdmissionLimit) {
      return 'capacity-reached';
    }
    // Historical leases have no class. Count them conservatively as editor claims.
    const editorFull = occupied >= policy.editorAdmissionLimit &&
      await RunnerInstance.countDocuments({ ...assignedFilter, claimedForBuild: { $ne: true } }).maxTimeMS(3000) >= policy.editorAdmissionLimit;
    if (editorFull && requests.every(candidate => candidate.priority < BUILD_REQUEST_PRIORITY)) return 'capacity-reached';

    const ready = await RunnerInstance.find({
      environment: this.environment, state: 'READY',
      projectId: { $exists: false }, runnerRequestId: { $exists: false }
    }).select('runnerType imageDigest templateVersion templateDigest')
      .limit(RUNNER_CAPACITY_CONFIG[this.environment].hardLimit).maxTimeMS(3000).lean();

    for (const candidate of requests) {
      if (editorFull && candidate.priority < BUILD_REQUEST_PRIORITY) continue;
      assertRunnerLeadership();
      // A queued request has not acquired a filesystem. Its release can follow
      // the elected controller during either rollout or rollback, including
      // requests still arriving from an older Main replica. The immutable image
      // also pins the runner agent; already assigned requests are never changed.
      const request = candidate.runnerType === 'vite' && (
        candidate.requestedImageDigest !== this.compatibility.imageDigest ||
        candidate.requestedTemplateVersion !== this.compatibility.templateVersion ||
        candidate.requestedTemplateDigest !== this.compatibility.templateDigest
      ) ? await retargetQueuedRunnerRequest(candidate, this.compatibility) : candidate;
      if (!request) continue;
      if (!ready.some((runner: any) => runner.runnerType === request.runnerType &&
          runner.imageDigest === request.requestedImageDigest &&
          runner.templateVersion === request.requestedTemplateVersion &&
          runner.templateDigest === request.requestedTemplateDigest)) continue;

      assertRunnerLeadership();
      const claimed = await claimOldestReadyRunner({
        environment: this.environment,
        runnerType: request.runnerType,
        imageDigest: request.requestedImageDigest,
        templateVersion: request.requestedTemplateVersion,
        templateDigest: request.requestedTemplateDigest,
        projectId: request.projectId,
        requestId: request._id as Types.ObjectId,
        controllerId: this.controllerId,
        claimedForBuild: request.priority >= BUILD_REQUEST_PRIORITY,
        leaseExpiresAt: new Date(Date.now() + 60_000)
      });
      if (!claimed) continue;

      await publishRunnerStatus(request.sessionId, {
        requestId: request.requestId,
        state: 'allocating',
        runnerId: claimed.runnerId
      }).catch(() => console.error('[RunnerController] Allocation status notification failed'));

      // The atomic READY -> CLAIMING transaction prepares a clean runner for an
      // in-place first claim. Restore retains the original project and session.
      return 'allocated';
    }
    return 'no-ready-runner';
  }
}
