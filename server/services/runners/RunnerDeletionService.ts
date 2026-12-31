import mongoose, { type Types } from 'mongoose';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import RunnerInstance from '../../models/RunnerInstance.mongoose.js';
import RunnerRequest from '../../models/RunnerRequest.mongoose.js';
import { releaseRunnerAdmission } from './RunnerAdmissionPolicy.js';
import { publishRunnerWake } from './RunnerPresenceService.js';
import type { RunnerEnvironment } from './RunnerTypes.js';

function currentEnvironment(): RunnerEnvironment {
  const value = (process.env.BUMPAI_ENVIRONMENT || (process.env.NODE_ENV === 'production' ? 'prod' : 'dev')).toLowerCase();
  if (value !== 'dev' && value !== 'prod') throw new Error('BUMPAI_ENVIRONMENT must be dev or prod');
  return value;
}

/** Fences durable state only. The elected controller owns Kubernetes deletion. */
export async function requestRunnerDeletionForProject(projectId: Types.ObjectId): Promise<void> {
  const environment = currentEnvironment();
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const request = await RunnerRequest.findOne({
        environment,
        projectId,
        state: { $in: ['QUEUED', 'ALLOCATING', 'READY'] }
      }).session(session);
      if (request) {
        if (request.state === 'QUEUED') await releaseRunnerAdmission(environment, session);
        request.state = 'CANCELLED';
        request.expiresAt = new Date(Date.now() + 60 * 60 * 1000);
        await request.save({ session });
      }

      const runner = await RunnerInstance.findOneAndUpdate(
        {
          environment,
          projectId,
          state: { $in: ['CLAIMING', 'RESTORING', 'ACTIVE', 'IDLE', 'DRAINING', 'FAILED'] }
        },
        {
          $set: {
            state: 'DRAINING',
            drainStartedAt: new Date(),
            terminationReason: 'project-deleted',
            lastErrorCode: null,
            lastErrorMessage: null
          }
        },
        { new: true, runValidators: true, session }
      );

      const projectUpdate = runner
        ? { $set: { runnerStatus: 'draining', lastRunnerActivityAt: new Date() } }
        : {
            $set: { runnerStatus: 'none', lastRunnerActivityAt: new Date() },
            $unset: { activeRunnerId: 1, runnerLeaseVersion: 1 }
          };
      await ProjectMetadata.updateOne({ _id: projectId }, projectUpdate, { session });
    });
  } finally {
    await session.endSession();
  }
  await publishRunnerWake(environment).catch(() => console.error('[RunnerDeletion] Controller wake notification failed; polling remains active'));
}
