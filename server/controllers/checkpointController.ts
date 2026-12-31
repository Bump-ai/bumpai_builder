// File: server/controllers/checkpointController.ts
import { randomUUID } from 'node:crypto';
import { Request, Response } from 'express';
import { Session } from '../models.js';
import { CheckpointService } from '../services/CheckpointService.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import RunnerRequest from '../models/RunnerRequest.mongoose.js';
import { sendToSession, getGlobalAiActiveState, setGlobalAiActiveState, clearGlobalAiActiveState, acquireLock, releaseLock } from '../services/SocketManager.js';
import { activeRequests } from '../ai-engine/index.js';
import { requestRunnerForBuilder } from '../services/runners/RunnerRequestService.js';
import { withRunnerWorkLease } from '../services/runners/RunnerPresenceService.js';
import { restoreCheckpointOnActiveRunner } from '../services/checkpoints/restore.js';
import { getVerifiedRestoreArtifact } from '../services/checkpoints/restoreArtifact.js';
import { draftRunnerReady, finishDirectCodeBatch, persistProjectDraft, refreshProjectDraft } from '../services/ProjectDraftService.js';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import { trackGeneration } from '../services/generationLifecycle.js';
import { findReplayCheckpoint } from '../services/messageReplay.js';

// ==================================================================================
// GET CHECKPOINTS
// ==================================================================================
export async function getCheckpoints(req: Request, res: Response) {
  try {
    // @ts-ignore
    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    // @ts-ignore
    const project = req.project;
    const checkpoints = await CheckpointService.listCheckpoints(project.userId, project.aiProjectId.toString());
    res.json({ success: true, checkpoints });
  } catch {
    res.status(500).json({ error: 'Failed to fetch checkpoints' });
  }
}

// ==================================================================================
// RESTORE CHECKPOINT (durable operation; may allocate a lazy Runner V2 lease)
// ==================================================================================
async function waitForRunnerRestore(operationId: string, projectMetadataId: string, requestId: string): Promise<void> {
  const deadline = Date.now() + 6 * 60 * 1000;
  while (Date.now() < deadline) {
    const [project, request] = await Promise.all([
      ProjectMetadata.findById(projectMetadataId)
        .select('checkpointRestoreOperationId checkpointRestoreStatus checkpointRestoreErrorCode'),
      RunnerRequest.findById(requestId).select('state failureCode')
    ]);
    if (!project || project.checkpointRestoreOperationId !== operationId) {
      throw new Error('Checkpoint restore operation lost its project fence');
    }
    if (project.checkpointRestoreStatus === 'succeeded') return;
    if (project.checkpointRestoreStatus === 'failed') {
      throw new Error(project.checkpointRestoreErrorCode || 'Checkpoint restore failed');
    }
    if (!request || request.state === 'FAILED' || request.state === 'CANCELLED') {
      throw new Error(request?.failureCode || 'Runner allocation failed during checkpoint restore');
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('Checkpoint restore timed out while preparing the development environment');
}

function restoreFailureCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/timed out/i.test(message)) return 'RESTORE_TIMEOUT';
  if (/allocation|queue|capacity/i.test(message)) return 'RESTORE_CAPACITY';
  if (/artifact|manifest|checksum|checkpoint (?:id|object).*unavailable|checkpoint not found/i.test(message)) return 'RESTORE_ARTIFACT';
  return 'RESTORE_FAILED';
}

export async function restoreCheckpoint(req: Request, res: Response) {
  let snapshotSessionId: string | undefined;
  let snapshotController: AbortController | undefined;
  let snapshotGlobal = false;
  let restoreLockKey: string | null = null;
  let releaseInBackground = false;
  try {
    // @ts-ignore
    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    // @ts-ignore
    const project = req.project;

    const checkpointId = req.params.checkpointId as string;
    const replayOfRequestId = req.body?.replayOfRequestId;

    const lastSession = await Session.findOne({ project: project.aiProjectId }).sort({ updatedAt: -1 });
    if (!lastSession) return res.status(404).json({ error: 'No project session found for checkpoint restore.' });

    // Check if AI is currently generating
    const isLocalActive = activeRequests.has(lastSession._id.toString());
    const isGlobalActive = !!(await getGlobalAiActiveState(lastSession._id.toString()));
    if (isLocalActive || isGlobalActive) {
      return res.status(409).json({ error: 'Cannot restore checkpoint while AI is currently generating. Please wait or cancel the generation.' });
    }

    const aiProjectIdStr = project.aiProjectId.toString();
    if (replayOfRequestId !== undefined && (typeof replayOfRequestId !== 'string' || !/^[\w-]{1,128}$/.test(replayOfRequestId) ||
      await findReplayCheckpoint(aiProjectIdStr, String(lastSession._id), replayOfRequestId, userId, project.creatorId || project.userId) !== checkpointId)) {
      return res.status(409).json({ error: 'This message has no available checkpoint you can replay.' });
    }
    const isRunnerV2 = process.env.RUNNER_POOL_V2 === 'true';
    const knownCheckpoint = (project.checkpoints || []).some((checkpoint: { id?: string }) => checkpoint.id === checkpointId);
    if (!knownCheckpoint) return res.status(404).json({ error: 'Checkpoint not found for this project.' });
    await getVerifiedRestoreArtifact(project.userId, aiProjectIdStr, checkpointId);

    if (isRunnerV2) {
      restoreLockKey = `restore_lock:${aiProjectIdStr}`;
      const acquired = await acquireLock(restoreLockKey, 10 * 60);
      if (!acquired) {
        return res.status(409).json({ error: 'A checkpoint restoration is already in progress for this project.' });
      }
    }

    // Fence the gap between checking AI activity and changing restore state.
    // Save uncheckpointed live edits before replacing the runner filesystem.
    const editingSessionId = String(lastSession._id);
    snapshotSessionId = editingSessionId;
    if (activeRequests.has(editingSessionId)) return res.status(409).json({ error: 'An edit is in progress. Stop it before restoring.' });
    snapshotController = new AbortController();
    activeRequests.set(editingSessionId, snapshotController);
    snapshotGlobal = await setGlobalAiActiveState(editingSessionId, 'active');
    if (!snapshotGlobal) return res.status(409).json({ error: 'An edit is in progress. Stop it before restoring.' });
    if (draftRunnerReady(project)) {
      await finishDirectCodeBatch(aiProjectIdStr, snapshotSessionId);
      await persistProjectDraft(aiProjectIdStr, snapshotSessionId);
    }

    const operationId = randomUUID();
    const startedAt = new Date();
    const operationStarted = await ProjectMetadata.updateOne(
      {
        _id: project._id,
        $or: [
          { checkpointRestoreStatus: { $ne: 'restoring' } },
          { checkpointRestoreStartedAt: { $lt: new Date(Date.now() - 10 * 60 * 1000) } },
          { checkpointRestoreStartedAt: { $exists: false } }
        ]
      },
      {
        $set: {
          status: 'restoring',
          checkpointRestoreOperationId: operationId,
          checkpointRestoreCheckpointId: checkpointId,
          checkpointRestoreStatus: 'restoring',
          checkpointRestoreStartedAt: startedAt,
          ...(replayOfRequestId ? { checkpointRestoreReplayRequestId: replayOfRequestId, checkpointRestoreReplayActorId: userId } : {}),
        },
        $unset: { checkpointRestoreErrorCode: 1, checkpointRestoreCompletedAt: 1,
          ...(!replayOfRequestId ? { checkpointRestoreReplayRequestId: 1, checkpointRestoreReplayActorId: 1 } : {}),
        }
      }
    );
    if (operationStarted.modifiedCount !== 1) {
      if (restoreLockKey) await releaseLock(restoreLockKey);
      restoreLockKey = null;
      return res.status(409).json({ error: 'A checkpoint restoration is already in progress for this project.' });
    }

    res.status(202).json({ success: true, message: 'Restoration started', operationId });
    releaseInBackground = true;

    (async () => {
      try {
        const runRestore = async () => {
          if (isRunnerV2) {
            const hasOwnedRunner = Boolean(project.activeRunnerId && ['active', 'idle', 'ready'].includes(project.runnerStatus || ''));
            if (hasOwnedRunner) {
              await restoreCheckpointOnActiveRunner(project, project.userId, checkpointId, operationId);
            } else {
              const allocation = await requestRunnerForBuilder(project, userId, lastSession._id.toString());
              await waitForRunnerRestore(operationId, project._id.toString(), allocation.request._id.toString());
            }
          } else {
            await CheckpointService.restoreCheckpoint(project.userId, aiProjectIdStr, checkpointId);
            await ProjectMetadata.updateOne(
              { _id: project._id, checkpointRestoreOperationId: operationId, checkpointRestoreStatus: 'restoring' },
              {
                $set: {
                  status: 'active',
                  checkpointRestoreStatus: 'succeeded',
                  checkpointRestoreCompletedAt: new Date()
                },
                $unset: { checkpointRestoreErrorCode: 1 }
              }
            );
          }
        };
        if (isRunnerV2) await withRunnerWorkLease(aiProjectIdStr, `checkpoint-restore-${operationId}`, runRestore);
        else await runRestore();

        try {
          const restoredSource = await RemoteExecutionService.sourceState(aiProjectIdStr);
          await ProjectMetadata.updateOne({ _id: project._id, checkpointRestoreOperationId: operationId, checkpointRestoreStatus: 'succeeded' }, {
            $set: { draftCheckpointRevision: restoredSource.revision },
            $unset: { draftBuildError: 1, draftBuildErrorRevision: 1 },
          });
        } catch { /* Old runners still retain the verified restore artifact. */ }
        void trackGeneration(refreshProjectDraft(aiProjectIdStr, { force: true })).catch(() => {
          console.warn('[CheckpointController] Static refresh will retry after restore.');
        });

        sendToSession(lastSession._id.toString(), {
          type: 'checkpoint_restored',
          checkpointId,
          operationId
        });
        console.log(`[CheckpointController] ✅ Checkpoint restoration ${operationId} complete for ${project.aiProjectId}`);

      } catch (error: any) {
        console.error(`[CheckpointController] ❌ Background restoration failed:`, error);
        const errorCode = restoreFailureCode(error);
        await ProjectMetadata.updateOne(
          { _id: project._id, checkpointRestoreOperationId: operationId, checkpointRestoreStatus: 'restoring' },
          {
            $set: {
              status: 'active',
              checkpointRestoreStatus: 'failed',
              checkpointRestoreErrorCode: errorCode,
              checkpointRestoreCompletedAt: new Date()
            }
          }
        );

        sendToSession(lastSession._id.toString(), {
          type: 'error',
          error: 'Failed to restore checkpoint. Please try again.',
          code: errorCode
        });
        sendToSession(lastSession._id.toString(), {
          type: 'checkpoint_restored',
          operationId,
          checkpointId,
          error: true,
          code: errorCode
        });
      } finally {
        if (restoreLockKey) await releaseLock(restoreLockKey);
      }
    })();

  } catch {
    if (!res.headersSent) res.status(500).json({ error: 'Failed to initiate restore' });
  } finally {
    if (snapshotSessionId && activeRequests.get(snapshotSessionId) === snapshotController) activeRequests.delete(snapshotSessionId);
    if (snapshotGlobal && snapshotSessionId) await clearGlobalAiActiveState(snapshotSessionId);
    if (restoreLockKey && !releaseInBackground) await releaseLock(restoreLockKey);
  }
}

// ==================================================================================
// DELETE CHECKPOINT
// ==================================================================================
export async function deleteCheckpoint(req: Request, res: Response) {
  try {
    // @ts-ignore
    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    // @ts-ignore
    const project = req.project;

    const checkpointId = req.params.checkpointId as string;
    await CheckpointService.deleteCheckpoint(project.userId, project.aiProjectId.toString(), checkpointId);
    res.json({ success: true, message: 'Checkpoint deleted' });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to delete checkpoint' });
  }
}
