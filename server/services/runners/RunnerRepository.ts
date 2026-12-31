import mongoose, { type ClientSession } from 'mongoose';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { releaseRunnerAdmission } from './RunnerAdmissionPolicy.js';
import RunnerInstance, { type IRunnerInstance } from '../../models/RunnerInstance.mongoose.js';
import RunnerRequest, { type IRunnerRequest } from '../../models/RunnerRequest.mongoose.js';
import { assertRunnerTransition, type RunnerCompatibility, type RunnerEnvironment, type RunnerState } from './RunnerTypes.js';
import { assertRunnerLeadership } from './RunnerRequestContext.js';

export interface RunnerTransitionReason {
  code: string;
  message?: string;
}

export interface RunnerTransitionPatch {
  bootId?: string;
  revisionName?: string;
  podUid?: string;
  nodeName?: string;
  zone?: string;
  leaseOwner?: string;
  leaseExpiresAt?: Date | null;
  capacityReservationActive?: boolean;
  warmingAt?: Date;
  readyAt?: Date;
  activeAt?: Date;
  idleSince?: Date | null;
  lastHealthAt?: Date;
  lastActivityAt?: Date;
  drainStartedAt?: Date;
  terminatedAt?: Date;
  terminationReason?: string;
  claimPreparedAt?: Date;
  restoreNonce?: string;
  restoreGeneration?: string;
  restoreChecksum?: string;
}

const SAFE_CODE = /^[A-Z0-9][A-Z0-9_.-]{0,79}$/;
const SECRET_LIKE_TEXT = /(authorization|bearer|credential|password|secret|token|signedurl|x-goog-signature)/i;

export function sanitizeTransitionReason(reason?: RunnerTransitionReason): RunnerTransitionReason | undefined {
  if (!reason) return undefined;
  if (!SAFE_CODE.test(reason.code)) throw new Error('Runner transition reason code is invalid');
  if (reason.message && SECRET_LIKE_TEXT.test(reason.message)) {
    return { code: reason.code, message: 'Sensitive error detail was redacted' };
  }
  return { code: reason.code, message: reason.message?.slice(0, 512) };
}

export async function transitionRunner(
  runnerId: string,
  environment: RunnerEnvironment,
  expectedState: RunnerState,
  expectedLeaseVersion: number,
  nextState: RunnerState,
  patch: RunnerTransitionPatch = {},
  reason?: RunnerTransitionReason,
  session?: ClientSession
): Promise<IRunnerInstance> {
  assertRunnerLeadership();
  assertRunnerTransition(expectedState, nextState);
  const safeReason = sanitizeTransitionReason(reason);
  const set: Record<string, unknown> = { ...patch, state: nextState };
  const unset: Record<string, 1> = {};

  if (patch.leaseExpiresAt === null) { delete set.leaseExpiresAt; unset.leaseExpiresAt = 1; }
  if (patch.idleSince === null) { delete set.idleSince; unset.idleSince = 1; }
  if (safeReason) {
    set.lastErrorCode = safeReason.code;
    set.lastErrorMessage = safeReason.message;
  }

  const updated = await RunnerInstance.findOneAndUpdate(
    { runnerId, environment, state: expectedState, leaseVersion: expectedLeaseVersion },
    { $set: set, ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}) },
    { new: true, runValidators: true, session }
  );

  if (!updated) {
    throw new Error('Runner transition lost compare-and-swap race or used a stale lease');
  }
  return updated;
}

export interface ClaimRunnerInput {
  claimedForBuild?: boolean;
  environment: RunnerEnvironment;
  runnerType: 'vite' | 'mobile';
  imageDigest: string;
  templateVersion: string;
  templateDigest: string;
  projectId: mongoose.Types.ObjectId;
  requestId: mongoose.Types.ObjectId;
  controllerId: string;
  leaseExpiresAt: Date;
}

/** Release changes apply only before ownership is acquired, never to a live runner. */
export async function retargetQueuedRunnerRequest(
  request: IRunnerRequest,
  compatibility: RunnerCompatibility
): Promise<IRunnerRequest | null> {
  assertRunnerLeadership();
  return RunnerRequest.findOneAndUpdate(
    {
      _id: request._id, environment: request.environment, projectId: request.projectId,
      runnerType: 'vite', state: 'QUEUED', assignedRunnerId: { $exists: false },
      requestedImageDigest: request.requestedImageDigest,
      requestedTemplateVersion: request.requestedTemplateVersion,
      requestedTemplateDigest: request.requestedTemplateDigest
    },
    { $set: {
      requestedImageDigest: compatibility.imageDigest,
      requestedTemplateVersion: compatibility.templateVersion,
      requestedTemplateDigest: compatibility.templateDigest
    } },
    { returnDocument: 'after', runValidators: true, maxTimeMS: 3000 }
  );
}

/** Claims the oldest compatible READY runner and changes all ownership atomically. */
export async function claimOldestReadyRunner(input: ClaimRunnerInput): Promise<IRunnerInstance | null> {
  assertRunnerLeadership();
  const session = await mongoose.startSession();
  let claimed: IRunnerInstance | null = null;
  const requestFence = {
    _id: input.requestId, environment: input.environment, projectId: input.projectId,
    runnerType: input.runnerType, state: 'QUEUED', assignedRunnerId: { $exists: false },
    requestedImageDigest: input.imageDigest,
    requestedTemplateVersion: input.templateVersion,
    requestedTemplateDigest: input.templateDigest
  };

  try {
    await session.withTransaction(async () => {
      assertRunnerLeadership();
      claimed = null;
      // Recheck after candidate selection/retargeting. A cancellation, claim, or
      // controller handoff must not pair a request with a different release.
      if (!await RunnerRequest.exists(requestFence).session(session)) return;
      claimed = await RunnerInstance.findOneAndUpdate(
        {
          environment: input.environment,
          runnerType: input.runnerType,
          state: 'READY',
          projectId: { $exists: false },
          runnerRequestId: { $exists: false },
          imageDigest: input.imageDigest,
          templateVersion: input.templateVersion,
          templateDigest: input.templateDigest
        },
        {
          $set: {
            state: 'CLAIMING',
            projectId: input.projectId,
            runnerRequestId: input.requestId,
            claimedForBuild: input.claimedForBuild === true,
            leaseOwner: input.controllerId,
            leaseExpiresAt: input.leaseExpiresAt,
            claimedAt: new Date(),
            // A READY runner is clean, single-use capacity with no prior
            // project owner. Keep its existing runner-scoped credential and
            // live revision so the warm filesystem can be claimed in place.
            // Recovery of a previously owned runner still increments the
            // lease and rotates the credential/revision below.
            claimPreparedAt: new Date()
          },
          $unset: { lastErrorCode: 1, lastErrorMessage: 1 }
        },
        { new: true, sort: { readyAt: 1, runnerId: 1 }, runValidators: true, session }
      );

      if (!claimed) return;

      assertRunnerLeadership();
      const requestUpdate = await RunnerRequest.updateOne(
        requestFence,
        {
          $set: {
            state: 'ALLOCATING',
            allocatingAt: new Date(),
            assignedRunnerId: claimed.runnerId
          },
          $inc: { attempts: 1 }
        },
        { session }
      );
      if (requestUpdate.modifiedCount !== 1) throw new Error('Runner request is no longer claimable');
      await releaseRunnerAdmission(input.environment, session);

      const projectUpdate = await ProjectMetadata.updateOne(
        { _id: input.projectId, activeRunnerId: { $exists: false } },
        {
          $set: {
            activeRunnerId: claimed.runnerId,
            runnerLeaseVersion: claimed.leaseVersion,
            runnerStatus: 'allocating',
            lastRunnerActivityAt: new Date()
          }
        },
        { session }
      );
      if (projectUpdate.modifiedCount !== 1) throw new Error('Project already owns a runner');
    });
    return claimed;
  } finally {
    await session.endSession();
  }
}

/** Fences an interrupted project runner before rotating its credential and revision. */
export async function beginRunnerRecovery(
  runnerId: string,
  environment: RunnerEnvironment,
  expectedState: 'ACTIVE' | 'IDLE',
  expectedLeaseVersion: number,
  expectedBootId: string
): Promise<IRunnerInstance | null> {
  const session = await mongoose.startSession();
  let recovering: IRunnerInstance | null = null;
  try {
    await session.withTransaction(async () => {
      recovering = await RunnerInstance.findOneAndUpdate(
        {
          runnerId,
          environment,
          state: expectedState,
          leaseVersion: expectedLeaseVersion,
          bootId: expectedBootId,
          projectId: { $exists: true },
          runnerRequestId: { $exists: true }
        },
        {
          $set: {
            state: 'CLAIMING',
            lastErrorCode: 'RUNNER_BOOT_CHANGED',
            lastErrorMessage: 'Runner restart recovery is in progress'
          },
          $unset: { claimPreparedAt: 1, restoreNonce: 1 },
          $inc: { leaseVersion: 1 }
        },
        { new: true, runValidators: true, session }
      );
      if (!recovering?.projectId || !recovering.runnerRequestId) return;

      const projectResult = await ProjectMetadata.updateOne(
        {
          _id: recovering.projectId,
          activeRunnerId: recovering.runnerId,
          runnerLeaseVersion: expectedLeaseVersion
        },
        {
          $set: {
            runnerLeaseVersion: recovering.leaseVersion,
            runnerStatus: 'restoring',
            lastRunnerActivityAt: new Date()
          }
        },
        { session }
      );
      if (projectResult.modifiedCount !== 1) throw new Error('Project recovery lost its runner lease fence');

      const requestResult = await RunnerRequest.updateOne(
        { _id: recovering.runnerRequestId, state: 'READY', assignedRunnerId: recovering.runnerId },
        { $set: { state: 'ALLOCATING', allocatingAt: new Date() }, $inc: { attempts: 1 } },
        { session }
      );
      if (requestResult.modifiedCount !== 1) throw new Error('Runner recovery lost its durable request fence');
    });
    return recovering;
  } finally {
    await session.endSession();
  }
}
