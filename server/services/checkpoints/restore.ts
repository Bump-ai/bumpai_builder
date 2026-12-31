import { randomBytes } from 'node:crypto';
import { isLocalMode } from '../../local/config.js';
import { objectReadUrl } from '../../local/storage.js';
import { RemoteExecutionService } from '../RemoteExecutionService.js';
import ProjectMetadata, { type IProjectMetadata } from '../../models/ProjectMetadata.mongoose.js';
import RunnerInstance from '../../models/RunnerInstance.mongoose.js';
import { acquireLock, releaseLock } from '../SocketManager.js';
import { runnerIdentityService } from '../runners/RunnerIdentityService.js';
import { withRunnerHeavyWorkLease } from '../runners/RunnerPresenceService.js';
import { requireStorageProject } from '../projectStorage.js';
import {
  createRestoreDownloadUrl,
  getVerifiedRestoreArtifact,
  promoteRestoreArtifact
} from './restoreArtifact.js';

interface ActiveRestoreResponse {
  success?: boolean;
  projectId?: string;
  checkpointGeneration?: string;
  bootId?: string;
}

async function waitForRestoredVite(
  identity: Awaited<ReturnType<typeof runnerIdentityService.getForProject>>,
  expectedBootId: string
): Promise<void> {
  const deadline = Date.now() + 45_000;
  let lastFailure = 'Vite did not report ready';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${identity.baseUrl}/_agent/health`, {
        headers: identity.headers,
        signal: AbortSignal.timeout(5_000)
      });
      if (response.ok) {
        const health = await response.json() as {
          status?: string;
          vite?: string;
          runnerId?: string;
          leaseVersion?: string;
          bootId?: string;
        };
        if (health.status === 'ok' && health.vite === 'running' && health.runnerId === identity.runnerId &&
            health.leaseVersion === String(identity.leaseVersion) && health.bootId === expectedBootId) return;
        lastFailure = 'Runner health identity or Vite readiness did not match';
      } else {
        lastFailure = `Runner health returned status ${response.status}`;
      }
    } catch (error: any) {
      lastFailure = error?.message || 'Runner health request failed';
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(lastFailure);
}

/** Restore a selected checkpoint into an already-owned Runner V2 lease. */
export async function restoreCheckpointOnActiveRunner(
  project: IProjectMetadata,
  userId: string,
  checkpointId: string,
  operationId: string
): Promise<void> {
  const aiProjectId = project.aiProjectId.toString();
  const identity = await runnerIdentityService.getForProject(aiProjectId);
  if (identity.state === 'DRAINING') throw new Error('The project runner is draining');
  const runner = await RunnerInstance.findOne({
    runnerId: identity.runnerId,
    projectId: project._id,
    leaseVersion: identity.leaseVersion,
    state: { $in: ['ACTIVE', 'IDLE'] }
  }).select('bootId');
  if (!runner?.bootId) throw new Error('The active runner identity is unavailable');

  const artifact = await getVerifiedRestoreArtifact(userId, aiProjectId, checkpointId);
  const downloadUrl = await createRestoreDownloadUrl(artifact);
  const restoreNonce = randomBytes(32).toString('base64url');
  const response = await withRunnerHeavyWorkLease(
    aiProjectId,
    `checkpoint-restore-${operationId}`,
    () => fetch(`${identity.baseUrl}/_agent/project/restore`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...identity.headers },
      body: JSON.stringify({
        downloadUrl,
        projectId: project._id.toString(),
        checkpointGeneration: artifact.generation,
        expectedChecksum: artifact.checksum,
        restoreNonce
      }),
      signal: AbortSignal.timeout(5 * 60 * 1000)
    })
  );
  if (!response.ok) throw new Error(`Runner checkpoint restore returned status ${response.status}`);
  const restored = await response.json() as ActiveRestoreResponse;
  if (!restored.success || restored.projectId !== project._id.toString() ||
      restored.checkpointGeneration !== artifact.generation || restored.bootId !== runner.bootId) {
    throw new Error('Runner checkpoint restore response failed identity verification');
  }
  await waitForRestoredVite(identity, runner.bootId);
  await promoteRestoreArtifact(userId, aiProjectId, artifact);

  const now = new Date();
  const updated = await ProjectMetadata.updateOne(
    {
      _id: project._id,
      checkpointRestoreOperationId: operationId,
      checkpointRestoreStatus: 'restoring',
      activeRunnerId: identity.runnerId,
      runnerLeaseVersion: identity.leaseVersion
    },
    {
      $set: {
        status: 'active',
        runnerStatus: 'active',
        lastRunnerActivityAt: now,
        lastCheckpointId: checkpointId,
        checkpointStorageUserId: artifact.storageUserId,
        lastCheckpointAt: now,
        checkpointGeneration: artifact.generation,
        checkpointChecksum: artifact.checksum,
        checkpointSizeBytes: artifact.sizeBytes,
        checkpointManifestGeneration: artifact.manifestGeneration,
        checkpointRestoreStatus: 'succeeded',
        checkpointRestoreCompletedAt: now
      },
      $unset: { checkpointRestoreErrorCode: 1, draftCheckpointRevision: 1 }
    }
  );
  if (updated.modifiedCount !== 1) throw new Error('Checkpoint restore completion lost its project lease fence');

}

/** Restore project source while leaving the current conversation and newer checkpoints intact. */
export async function restoreLegacyCheckpoint(userId: string, projectId: string, checkpointId: string): Promise<void> {
  userId = (await requireStorageProject(projectId)).userId;
  
  console.log(`[CheckpointService] 🔄 Restoring checkpoint ${checkpointId} for ${projectId}...`);

  const lockKey = `restore_lock:${projectId}`;
  const acquired = await acquireLock(lockKey, 120); 
  if (!acquired) {
      throw new Error('A checkpoint restoration is already in progress for this project.');
  }

  try {
    const artifact = await getVerifiedRestoreArtifact(userId, projectId, checkpointId);
    if (isLocalMode()) {
      const { localRunnerRuntime } = await import('../../local/runnerRuntime.js');
      await localRunnerRuntime.restore(projectId, {
        downloadUrl: await createRestoreDownloadUrl(artifact),
        generation: artifact.generation,
        checksum: artifact.checksum,
      });
      await promoteRestoreArtifact(userId, projectId, artifact);
      await ProjectMetadata.updateOne({ aiProjectId: projectId }, { $set: {
        lastCheckpointId: checkpointId,
        checkpointStorageUserId: artifact.storageUserId,
        lastCheckpointAt: new Date(),
        checkpointGeneration: artifact.generation,
        checkpointChecksum: artifact.checksum,
        checkpointSizeBytes: artifact.sizeBytes,
        checkpointManifestGeneration: artifact.manifestGeneration,
      }, $unset: { draftCheckpointRevision: 1 } });
      return;
    }
    const fileToDownload = artifact.file;
    
    const downloadUrl = await objectReadUrl(fileToDownload, Date.now() + 15 * 60 * 1000);

    try {
        console.log(`[CheckpointService] 🛑 Stopping Vite on remote agent before wiping...`);
        await RemoteExecutionService.stopVite(projectId);
    } catch (err: any) {
        console.warn(`[CheckpointService] ⚠️ Could not cleanly stop Vite (it might already be stopped):`, err.message);
    }

    const downloadCmd = `wget -qO /tmp/project.tar.gz "${downloadUrl}"`;
    const wipeCmd = `find /app -mindepth 1 -maxdepth 1 ! -name "node_modules" ! -name ".git" ! -name ".bumpai" -exec rm -rf {} +`;
    const extractCmd = `tar -xzf /tmp/project.tar.gz -C /app`;
    
    let isMobile = false;
    const projectMeta = await ProjectMetadata.findOne({ aiProjectId: projectId }).populate('templateId');
    if (projectMeta && projectMeta.templateId) {
        const templateName = (projectMeta.templateId as any).name || '';
        isMobile = templateName.toLowerCase().includes('expo');
    }

    const npmCmd = isMobile
        ? `cd /app && npm install --no-audit --no-fund`
        : `cd /app && npm install --include-dev --no-audit --no-fund`;
    
    const cleanupCmd = `rm /tmp/project.tar.gz`;
    
    const fullCommand = `${downloadCmd} && ${wipeCmd} && ${extractCmd} && ${npmCmd} && ${cleanupCmd}`;
    
    console.log(`[CheckpointService] Executing remote download & extract for ${projectId}...`);
    await RemoteExecutionService.exec(projectId, fullCommand);
    await promoteRestoreArtifact(userId, projectId, artifact);
    await ProjectMetadata.updateOne({ aiProjectId: projectId }, { $set: {
      lastCheckpointId: checkpointId,
      checkpointStorageUserId: artifact.storageUserId,
      lastCheckpointAt: new Date(),
      checkpointGeneration: artifact.generation,
      checkpointChecksum: artifact.checksum,
      checkpointSizeBytes: artifact.sizeBytes,
      checkpointManifestGeneration: artifact.manifestGeneration,
    }, $unset: { draftCheckpointRevision: 1 } });
    console.log(`[CheckpointService] ✅ Code successfully restored from GCS.`);

    try {
        console.log(`[CheckpointService] 🚀 Restarting Vite on remote agent...`);
        await RemoteExecutionService.startVite(projectId);
        console.log(`[CheckpointService] ✅ Vite successfully restarted.`);
    } catch (err: any) {
        console.error(`[CheckpointService] ❌ Failed to start Vite after restore:`, err.message);
    }

    // Restoring selects source; it does not delete newer recovery points or
    // publish the public website. The controller schedules one background
    // static refresh after the restore operation has actually succeeded.
    console.log(`[CheckpointService] Restored checkpoint: ${checkpointId}`);

  } catch (error) {
    console.error(`[CheckpointService] ❌ Failed to restore checkpoint:`, error);
    throw error;
  } finally {
    await releaseLock(lockKey);
  }
}
