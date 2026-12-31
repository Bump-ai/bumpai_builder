import { createHash, randomUUID } from 'node:crypto';
import mongoose, { type Types } from 'mongoose';
import ProjectMetadata, { type IProjectMetadata } from '../../models/ProjectMetadata.mongoose.js';
import RunnerRequest, { type IRunnerRequest } from '../../models/RunnerRequest.mongoose.js';
import type { RunnerEnvironment, RunnerRequestState } from './RunnerTypes.js';
import { publishRunnerWake, recordRunnerPrompt } from './RunnerPresenceService.js';
import RunnerInstance from '../../models/RunnerInstance.mongoose.js';
import { BUILD_REQUEST_PRIORITY, ensureRunnerAdmission, reserveRunnerAdmission } from './RunnerAdmissionPolicy.js';

const LIVE_REQUEST_STATES: RunnerRequestState[] = ['QUEUED', 'ALLOCATING', 'READY'];
const SHA256_DIGEST = /^sha256:[a-f\d]{64}$/i;

function environment(): RunnerEnvironment {
  const configured = (process.env.BUMPAI_ENVIRONMENT || (process.env.NODE_ENV === 'production' ? 'prod' : 'dev')).toLowerCase();
  if (configured !== 'dev' && configured !== 'prod') throw new Error('BUMPAI_ENVIRONMENT must be dev or prod');
  return configured;
}

function requiredDigest(name: 'RUNNER_IMAGE_DIGEST' | 'RUNNER_TEMPLATE_DIGEST'): string {
  const value = process.env[name];
  if (!value || !SHA256_DIGEST.test(value)) throw new Error(`${name} must be an immutable sha256 digest`);
  return value;
}

function requestStatus(state: RunnerRequestState): IProjectMetadata['runnerStatus'] {
  switch (state) {
    case 'QUEUED': return 'queued';
    case 'ALLOCATING': return 'allocating';
    case 'READY': return 'ready';
    case 'FAILED': return 'failed';
    case 'CANCELLED': return 'none';
  }
}

function duplicateKey(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: number }).code === 11000);
}

export interface BuilderRunnerRequestResult {
  request: IRunnerRequest;
  queuePosition: number | null;
  reused: boolean;
  previewUrl: string | null;
  draining?: boolean;
}

export async function requestRunnerForBuilder(
  project: IProjectMetadata,
  userId: string,
  sessionId: string,
  options: { background?: boolean; build?: boolean } = {}
): Promise<BuilderRunnerRequestResult> {
  if (!project.workspaceId) throw new Error('Project workspace is required for runner allocation');
  if (!sessionId || !userId) throw new Error('Authenticated Builder session is required for runner allocation');

  const env = environment();
  const priority = env === 'prod' && options.build ? BUILD_REQUEST_PRIORITY : options.background ? 10 : 100;
  const idempotencyKey = createHash('sha256')
    .update(`builder-open:${env}:${project._id.toString()}:${sessionId}:${project.lastCheckpointId || 'initial'}`)
    .digest('hex');

  let request = await RunnerRequest.findOne({
    environment: env,
    projectId: project._id,
    state: { $in: LIVE_REQUEST_STATES }
  });
  let reused = Boolean(request);

  if (!request) {
    const requestedTemplateVersion = process.env.RUNNER_TEMPLATE_VERSION || 'v1';
    const requestedTemplateDigest = requiredDigest('RUNNER_TEMPLATE_DIGEST');
    const requestedImageDigest = requiredDigest('RUNNER_IMAGE_DIGEST');
    await ensureRunnerAdmission(env);
    const transaction = await mongoose.startSession();
    try {
      await transaction.withTransaction(async () => {
        if (!await reserveRunnerAdmission(env, transaction, Boolean(options.build))) {
          throw new Error('Runner queue is at its admission limit');
        }
        const queuedAt = new Date();
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
        const retried = await RunnerRequest.findOneAndUpdate(
          { environment: env, idempotencyKey, state: { $in: ['FAILED', 'CANCELLED'] } },
          {
            $set: {
              requestId: randomUUID(),
              userId,
              sessionId,
              workspaceId: project.workspaceId,
              requestedTemplateVersion,
              requestedTemplateDigest,
              requestedImageDigest,
              state: 'QUEUED',
              priority,
              attempts: 0,
              queuedAt,
              expiresAt
            },
            $unset: {
              nextAttemptAt: 1,
              allocatingAt: 1,
              readyAt: 1,
              assignedRunnerId: 1,
              failureCode: 1,
              failureMessage: 1
            }
          },
          { new: true, runValidators: true, session: transaction }
        );
        if (retried) {
          request = retried;
          return;
        }
        const created = await RunnerRequest.create([{
          requestId: randomUUID(),
          projectId: project._id as Types.ObjectId,
          aiProjectId: project.aiProjectId,
          userId,
          sessionId,
          workspaceId: project.workspaceId,
          environment: env,
          runnerType: 'vite',
          requestedTemplateVersion,
          requestedTemplateDigest,
          requestedImageDigest,
          priority,
          idempotencyKey,
          state: 'QUEUED',
          queuedAt,
          expiresAt
        }], { session: transaction });
        request = created[0];
      });
    } catch (error) {
      if (!duplicateKey(error)) throw error;
      request = await RunnerRequest.findOne({
        environment: env,
        $or: [
          { projectId: project._id, state: { $in: LIVE_REQUEST_STATES } },
          { idempotencyKey, state: { $in: LIVE_REQUEST_STATES } }
        ]
      });
      if (!request) throw new Error('Runner request duplicate guard fired without a reusable request');
      reused = true;
    } finally {
      await transaction.endSession();
    }
  }

  if (!options.background) {
    await recordRunnerPrompt(project._id.toString());
    if (request.state === 'QUEUED' && request.priority < priority) {
      await RunnerRequest.updateOne({ _id: request._id, state: 'QUEUED' }, { $max: { priority } });
      request.priority = priority;
    }
  }
  const updatedProject = await ProjectMetadata.findOneAndUpdate(
    { _id: project._id, runnerStatus: { $ne: 'draining' } },
    { $set: {
      ...(request.state !== 'READY' ? { runnerStatus: requestStatus(request.state) } : {}),
      ...(!reused ? { runnerWakeAt: new Date() } : {}),
    }, $inc: { runnerActivityVersion: 1 } },
    { new: true }
  );

  const queuePosition = request.state === 'QUEUED'
    ? await RunnerRequest.countDocuments({
      environment: env,
      state: 'QUEUED',
      $or: [
        { priority: { $gt: request.priority } },
        { priority: request.priority, queuedAt: { $lt: request.queuedAt } }
      ]
    }) + 1
    : null;

  await publishRunnerWake(env).catch(() => console.error('[RunnerRequest] Controller wake notification failed; polling remains active'));

  let previewUrl: string | null = null;
  if (request.state === 'READY' && request.assignedRunnerId) {
    const runner = await RunnerInstance.findOne({
      environment: env,
      runnerId: request.assignedRunnerId,
      projectId: project._id,
      state: { $in: ['ACTIVE', 'IDLE'] }
    }).select('serviceName').lean();
    const liveDomain = process.env.DEV_SERVER_DOMAIN?.trim();
    if (runner && liveDomain) previewUrl = `https://${runner.serviceName}.${liveDomain}`;
    if (runner && process.env.NODE_ENV === 'production' && !liveDomain) {
      throw new Error('DEV_SERVER_DOMAIN is required for a production Runner V2 preview');
    }
  }

  return { request, queuePosition, reused, previewUrl: updatedProject ? previewUrl : null, draining: !updatedProject };
}
