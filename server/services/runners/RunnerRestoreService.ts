import mongoose from 'mongoose';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import RunnerInstance from '../../models/RunnerInstance.mongoose.js';
import RunnerRequest from '../../models/RunnerRequest.mongoose.js';
import { RunnerCredentialService } from './RunnerCredentialService.js';
import { transitionRunner } from './RunnerRepository.js';
import type { RunnerEnvironment } from './RunnerTypes.js';
import { publishRunnerStatus, publishSessionEvent, withRunnerHeavyWorkLease } from './RunnerPresenceService.js';
import { runnerPrivateBaseUrl } from './RunnerInternalUrl.js';
import { assertRunnerLeadership, runnerRequestSignal } from './RunnerRequestContext.js';
import {
  createRestoreDownloadUrl,
  getVerifiedRestoreArtifact,
  promoteRestoreArtifact
} from '../checkpoints/restoreArtifact.js';

interface RestoreResponse {
  success?: boolean;
  projectId?: string;
  checkpointGeneration?: string;
  checkpointSourceRevision?: string;
  bootId?: string;
}

export class RunnerRestoreService {
  constructor(
    private readonly environment: RunnerEnvironment,
    private readonly bucketName: string,
    private readonly credentials = new RunnerCredentialService()
  ) {}

  private async waitForVite(
    baseUrl: string,
    headers: Record<string, string>,
    runner: { runnerId: string; leaseVersion: number; bootId?: string }
  ): Promise<void> {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`${baseUrl}/_agent/health`, {
          headers,
          signal: runnerRequestSignal(5_000)
        });
        if (response.ok) {
          const health = await response.json() as {
            status?: string;
            vite?: string;
            runnerId?: string;
            leaseVersion?: string;
            bootId?: string;
          };
          if (health.status === 'ok' && health.vite === 'running' && health.runnerId === runner.runnerId &&
              health.leaseVersion === String(runner.leaseVersion) && health.bootId === runner.bootId) return;
        }
      } catch {
        assertRunnerLeadership();
        // Vite starts asynchronously after extraction; retry within the bounded deadline.
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error('Restored runner did not report Vite ready before the deadline');
  }

  async restore(runnerId: string): Promise<boolean> {
    const runner = await RunnerInstance.findOne({
      runnerId,
      environment: this.environment,
      state: 'RESTORING'
    }).select('+credentialCiphertext +credentialIv +credentialTag +credentialKeyVersion +restoreNonce');
    if (!runner || !runner.projectId || !runner.runnerRequestId || !runner.restoreNonce) return false;

    const project = await ProjectMetadata.findById(runner.projectId);
    if (!project) throw new Error('Runner project metadata is missing');
    const requestRecord = await RunnerRequest.findById(runner.runnerRequestId).select('sessionId requestId');
    if (!requestRecord) throw new Error('Runner request metadata is missing');
    const restoreOperationId = project.checkpointRestoreStatus === 'restoring'
      ? project.checkpointRestoreOperationId
      : undefined;
    const checkpointId = (restoreOperationId && project.checkpointRestoreCheckpointId) || project.lastCheckpointId || [...(project.checkpoints || [])]
      .sort((left, right) => right.timestamp.getTime() - left.timestamp.getTime())[0]?.id;
    if (!checkpointId) throw new Error('Checkpoint ID is unavailable');
    const artifact = await getVerifiedRestoreArtifact(project.userId, project.aiProjectId.toString(), checkpointId);
    if (artifact.bucket.name !== this.bucketName) throw new Error('Checkpoint restore bucket does not match the controller environment');
    const generation = artifact.generation;
    const expectedChecksum = artifact.checksum;
    const downloadUrl = await createRestoreDownloadUrl(artifact);
    const credential = this.credentials.decrypt({
      credentialCiphertext: runner.credentialCiphertext,
      credentialIv: runner.credentialIv,
      credentialTag: runner.credentialTag,
      credentialKeyVersion: runner.credentialKeyVersion
    }, {
      environment: runner.environment,
      runnerId: runner.runnerId,
      leaseVersion: runner.leaseVersion
    });
    const baseUrl = runnerPrivateBaseUrl(runner.namespace, runner.revisionName);
    const response = await withRunnerHeavyWorkLease(
      project.aiProjectId.toString(),
      `restore-${runner.runnerId}-${runner.leaseVersion}`,
      () => fetch(`${baseUrl}/_agent/project/restore`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-agent-secret': credential,
          'x-runner-id': runner.runnerId,
          'x-runner-lease-version': String(runner.leaseVersion)
        },
        body: JSON.stringify({
          downloadUrl,
          projectId: project._id.toString(),
          checkpointGeneration: generation,
          expectedChecksum,
          restoreNonce: runner.restoreNonce
        }),
        signal: runnerRequestSignal(5 * 60 * 1000)
      })
    );
    if (!response.ok) throw new Error(`Runner restore returned status ${response.status}`);
    const restored = await response.json() as RestoreResponse;
    if (!restored.success || restored.projectId !== project._id.toString() ||
        restored.checkpointGeneration !== generation || restored.bootId !== runner.bootId) {
      throw new Error('Runner restore response failed identity verification');
    }
    const sourceRevision = typeof restored.checkpointSourceRevision === 'string' &&
      /^[a-f0-9]{64}$/.test(restored.checkpointSourceRevision)
      ? restored.checkpointSourceRevision
      : undefined;

    const controlHeaders = {
      'content-type': 'application/json',
      'x-agent-secret': credential,
      'x-runner-id': runner.runnerId,
      'x-runner-lease-version': String(runner.leaseVersion)
    };
    await this.waitForVite(baseUrl, controlHeaders, runner);

    const trafficResponse = await fetch(`${baseUrl}/_agent/gateway/traffic`, {
      method: 'POST',
      headers: controlHeaders,
      body: JSON.stringify({ allowed: true }),
      signal: runnerRequestSignal(5000)
    });
    if (!trafficResponse.ok) throw new Error('Restored runner data-plane activation failed');
    const traffic = await trafficResponse.json() as { success?: boolean; allowed?: boolean };
    if (!traffic.success || traffic.allowed !== true) throw new Error('Runner data-plane activation was not acknowledged');

    if (restoreOperationId) {
      await promoteRestoreArtifact(project.userId, project.aiProjectId.toString(), artifact);
    }

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await transitionRunner(
          runner.runnerId,
          runner.environment,
          'RESTORING',
          runner.leaseVersion,
          'ACTIVE',
          {
            activeAt: new Date(),
            lastActivityAt: new Date(),
            restoreGeneration: generation,
            restoreChecksum: expectedChecksum
          },
          undefined,
          session
        );
        const requestResult = await RunnerRequest.updateOne(
          { _id: runner.runnerRequestId, state: 'ALLOCATING', assignedRunnerId: runner.runnerId },
          {
            $set: { state: 'READY', readyAt: new Date() },
            $unset: { expiresAt: 1 }
          },
          { session }
        );
        if (requestResult.modifiedCount !== 1) throw new Error('Runner request completion lost state fence');
        const now = new Date();
        const projectFilter: Record<string, unknown> = {
          _id: project._id,
          activeRunnerId: runner.runnerId,
          runnerLeaseVersion: runner.leaseVersion
        };
        if (restoreOperationId) {
          projectFilter.checkpointRestoreOperationId = restoreOperationId;
          projectFilter.checkpointRestoreStatus = 'restoring';
        } else if (project.lastCheckpointId) {
          projectFilter.lastCheckpointId = checkpointId;
        }
        const set: Record<string, unknown> = {
          status: 'active',
          runnerStatus: 'active',
          lastRunnerActivityAt: now,
          lastCheckpointId: checkpointId,
          checkpointStorageUserId: artifact.storageUserId,
          lastCheckpointAt: now,
          checkpointGeneration: generation,
          checkpointChecksum: expectedChecksum,
          checkpointSizeBytes: artifact.sizeBytes,
          checkpointManifestGeneration: artifact.manifestGeneration
        };
        if (sourceRevision) set.draftCheckpointRevision = sourceRevision;
        if (restoreOperationId) {
          set.checkpointRestoreStatus = 'succeeded';
          set.checkpointRestoreCompletedAt = now;
        }
        const projectResult = await ProjectMetadata.updateOne(
          projectFilter,
          {
            $set: set,
            ...(restoreOperationId ? {
              $unset: { checkpointRestoreErrorCode: 1, ...(!sourceRevision ? { draftCheckpointRevision: 1 } : {}) },
            } : {})
          },
          { session }
        );
        if (projectResult.modifiedCount !== 1) throw new Error('Project runner activation lost lease fence');
      });
    } finally {
      await session.endSession();
    }

    await publishRunnerStatus(requestRecord.sessionId, {
      requestId: requestRecord.requestId,
      state: 'active',
      runnerId: runner.runnerId,
      previewUrl: process.env.DEV_SERVER_DOMAIN
        ? `https://${runner.serviceName}.${process.env.DEV_SERVER_DOMAIN}`
        : undefined
    }).catch(() => console.error('[RunnerController] Activation status notification failed'));
    if (restoreOperationId) {
      await publishSessionEvent(requestRecord.sessionId, {
        type: 'checkpoint_restored',
        checkpointId,
        operationId: restoreOperationId
      }).catch(() => console.error('[RunnerController] Checkpoint restore notification failed'));
    }
    return true;
  }
}
