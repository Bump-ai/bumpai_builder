import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { Session } from '../models.js';
import { RemoteExecutionService } from './RemoteExecutionService.js';
import { CheckpointService } from './CheckpointService.js';
import { hasBuiltProjectPreview, INITIAL_TEMPLATE_CHECKPOINT_TITLE } from './checkpoints/starter.js';
import { saveDraftRevision } from './draftSync.js';
import { isLocalMode } from '../local/config.js';
import { localRunnerRuntime } from '../local/runnerRuntime.js';
import { activeRequests } from '../ai-engine/index.js';
import { getGlobalAiActiveState } from './SocketManager.js';
import { recordRunnerPrompt, withRunnerWorkLease } from './runners/RunnerPresenceService.js';
import { isGenerationShutdownStarted, trackGeneration } from './generationLifecycle.js';
import { pinRunPreview } from './projectStorage.js';
import { newCodeBatch, pendingCodeChange, resolveCodeBatch, settleCodeChange } from './directCodeHistory.js';
import type { DirectCodeBatch } from '../models/ProjectMetadata.mongoose.js';

export const DRAFT_SYNC_INTERVAL_MS = 5 * 60_000;

export function draftRunnerReady(project: any): boolean {
  if (project.status === 'restoring' || project.status === 'deleted') return false;
  if (isLocalMode()) return localRunnerRuntime.getStatus(String(project.aiProjectId)) === 'READY';
  if (process.env.RUNNER_POOL_V2 === 'true') return Boolean(project.activeRunnerId && ['active', 'idle', 'ready'].includes(project.runnerStatus));
  return Boolean(project.activeVitePodId);
}

async function withDraftLock<T>(project: any, action: (current: any, assertCurrent: () => Promise<void>) => Promise<T>,
  kind: 'source' | 'preview' = 'source', waitForLease?: AbortSignal): Promise<T> {
  const token = randomUUID();
  const tokenField = kind === 'source' ? 'draftSyncLeaseToken' : 'previewSyncLeaseToken';
  const untilField = kind === 'source' ? 'draftSyncLeaseUntil' : 'previewSyncLeaseUntil';
  const fence = { _id: project._id, activeRunnerId: project.activeRunnerId, runnerLeaseVersion: project.runnerLeaseVersion, status: { $nin: ['deleted', 'restoring'] } };
  const acquire = () => ProjectMetadata.findOneAndUpdate({ ...fence, $or: [
    { [untilField]: { $exists: false } }, { [untilField]: { $lt: new Date() } },
  ] }, { $set: { [tokenField]: token, [untilField]: new Date(Date.now() + 10 * 60_000) } }, { returnDocument: 'after' }).lean();
  let current = await acquire();
  const deadline = Date.now() + 30_000;
  while (!current && waitForLease && Date.now() < deadline) {
    await delay(250, undefined, { signal: waitForLease });
    current = await acquire();
  }
  if (!current) throw new Error('The draft is being saved or restored. Try again shortly.');
  const assertCurrent = async () => {
    if (!await ProjectMetadata.exists({ ...fence, [tokenField]: token, [untilField]: { $gt: new Date() } })) throw new Error('Draft runner changed during save.');
  };
  const execute = () => action(current, assertCurrent);
  try {
    return process.env.RUNNER_POOL_V2 === 'true' && !isLocalMode()
      ? await withRunnerWorkLease(String(project.aiProjectId), `draft-${token}`, execute)
      : await execute();
  } finally {
    await ProjectMetadata.updateOne({ _id: project._id, [tokenField]: token }, { $unset: { [tokenField]: 1, [untilField]: 1 } });
  }
}

async function saveCurrentDraft(project: any, sessionId: string | undefined, assertCurrent: () => Promise<void>) {
  const aiProjectId = String(project.aiProjectId);
  let createdCheckpointId: string | undefined;
  const saved = await saveDraftRevision({
    savedRevision: project.draftCheckpointRevision,
    readRevision: async () => (await RemoteExecutionService.sourceState(aiProjectId)).revision,
    checkpoint: async () => {
      await assertCurrent();
      const checkpoint = await CheckpointService.createCheckpoint(project.userId, aiProjectId, aiProjectId, sessionId);
      if (!checkpoint.reused) createdCheckpointId = checkpoint.checkpointId;
    },
    markSaved: async revision => {
      await assertCurrent();
      const marked = await ProjectMetadata.updateOne({ _id: project._id, draftSyncLeaseToken: project.draftSyncLeaseToken,
        activeRunnerId: project.activeRunnerId, runnerLeaseVersion: project.runnerLeaseVersion,
      }, { $set: { draftCheckpointRevision: revision } });
      if (marked.matchedCount !== 1) throw new Error('Draft save lost its runner fence.');
    },
  });
  return { ...saved, createdCheckpointId, checkpointId: createdCheckpointId ?? project.lastCheckpointId };
}

/** Called even on Stop/failure; no build, publication, or Vite restart. */
async function saveLockedDraft(current: any, sessionId: string | undefined, assertCurrent: () => Promise<void>) {
  const aiProjectId = String(current.aiProjectId);
  const saved = await saveCurrentDraft(current, sessionId, assertCurrent).catch(async error => {
    if (!String(error).includes('source/state, 404')) throw error;
    // Transitional old runners lack source fingerprints. Still save their source for recovery.
    await assertCurrent();
    const checkpoint = await CheckpointService.createCheckpoint(current.userId, aiProjectId, aiProjectId, sessionId);
    return { stable: true, revision: undefined, createdCheckpointId: checkpoint.reused ? undefined : checkpoint.checkpointId, checkpointId: checkpoint.checkpointId };
  });
  if (!saved.stable) throw new Error('Source changed while saving. The latest revision will retry.');
  return saved;
}

export async function persistProjectDraft(aiProjectId: string, sessionId?: string, title?: string): Promise<{ revision?: string; checkpointId?: string }> {
  const project = await ProjectMetadata.findOne({ aiProjectId }).lean();
  if (!project || !draftRunnerReady(project)) throw new Error('The draft runner is not ready to save.');
  const saved = await withDraftLock(project, async (current, assertCurrent) => {
    const result = await saveLockedDraft(current, sessionId, assertCurrent);
    if (result.stable && title && result.createdCheckpointId) {
      await ProjectMetadata.updateOne({ _id: current._id, 'checkpoints.id': result.createdCheckpointId },
        { $set: { 'checkpoints.$.title': title } }).catch(() => console.warn('[ProjectDraft] Checkpoint title could not be saved.'));
    }
    return result;
  });
  return { revision: saved.revision, checkpointId: saved.checkpointId };
}

async function writeCodeBatch(project: any, batch?: DirectCodeBatch) {
  const result = await ProjectMetadata.updateOne({ _id: project._id, draftSyncLeaseToken: project.draftSyncLeaseToken,
    activeRunnerId: project.activeRunnerId, runnerLeaseVersion: project.runnerLeaseVersion, draftSyncLeaseUntil: { $gt: new Date() },
  }, batch ? { $set: { directCodeBatch: batch } } : { $unset: { directCodeBatch: 1 } });
  if (result.matchedCount !== 1) throw new Error('Code save lost its runner fence.');
}

/** Called under the same session lock used by builds, restore and GitHub. */
export async function saveDirectCodeEdit(aiProjectId: string, sessionId: string,
  edit: { path: string; content: string; expectedContent: string }, write: () => Promise<Response>) {
  const project = await ProjectMetadata.findOne({ aiProjectId }).lean();
  if (!project || !draftRunnerReady(project)) throw new Error('The draft runner is not ready to save.');
  return withDraftLock(project, async (current, assertCurrent) => {
    const changed = edit.content !== edit.expectedContent;
    let batch = current.directCodeBatch as DirectCodeBatch | undefined;
    if (changed) {
      if (!batch || batch.pending) {
        // Verify a baseline before the first write, or recover an interrupted write.
        const saved = await saveLockedDraft(current, sessionId, assertCurrent);
        if (!saved.checkpointId) throw new Error('No verified Code edit baseline is available.');
        const latest = await ProjectMetadata.findOne({ _id: current._id, draftSyncLeaseToken: current.draftSyncLeaseToken }).lean();
        if (!latest) throw new Error('Code save lost its source lock.');
        current = latest;
        batch = await resolveCodeBatch(latest) ?? newCodeBatch(sessionId, saved.checkpointId);
      }
      await writeCodeBatch(current, { ...batch, pending: pendingCodeChange(edit.path, edit.expectedContent, edit.content) });
    }
    await assertCurrent();
    const response = await write();
    if (!response.ok) {
      // A timeout or 5xx can happen after the runner wrote the file. Leave its
      // intent for recovery; conflicts and validation errors did not write.
      if (changed && response.status < 500) await writeCodeBatch(current, batch?.changes.length ? batch : undefined);
      return { response, durable: false };
    }
    // A failed CAS must never extend the runner lifetime. The work lease
    // protects this gap between the write and the activity update.
    await recordRunnerPrompt(String(current._id)).catch(() => console.warn('[ProjectDraft] Could not refresh runner activity after a Code save.'));
    const durable = await (async () => {
      if (changed && batch) await writeCodeBatch(current, settleCodeChange({ ...batch,
        pending: pendingCodeChange(edit.path, edit.expectedContent, edit.content) }, true));
      await saveLockedDraft(current, sessionId, assertCurrent);
      return true;
    })().catch(() => false);
    return { response, durable };
  });
}

/** Close the batch before another source writer takes its own baseline. */
export async function finishDirectCodeBatch(aiProjectId: string, sessionId: string) {
  const project = await ProjectMetadata.findOne({ aiProjectId, 'directCodeBatch.id': { $exists: true } }).lean();
  if (!project) return;
  if (!draftRunnerReady(project)) throw new Error('The Code edits are waiting for the live runner to finish saving.');
  await withDraftLock(project, async (current, assertCurrent) => {
    if (!current.directCodeBatch) return;
    await saveLockedDraft(current, sessionId, assertCurrent);
    await writeCodeBatch(current);
  });
}

/** Explicit publish forces this path before copying the private static artifact.
 * Background refresh never calls the public PublishService. */
export async function refreshProjectDraft(aiProjectId: string, options: {
  force?: boolean; requestId?: string; sourceEditOwner?: AbortController; expectedSourceRevision?: string;
} = {}): Promise<boolean> {
  if (isGenerationShutdownStarted()) return false;
  const project = await ProjectMetadata.findOne({ aiProjectId }).lean();
  if (!project || !draftRunnerReady(project)) return false;
  // A runner can be ready with only the starter files after a failed or
  // cancelled first run. Compiling those files in maintenance would promote
  // the template to the project's first successful preview.
  if (!hasBuiltProjectPreview(project) && !project.directCodeBatch?.changes.length && !options.force) return false;
  const session = await Session.findOne({ project: aiProjectId }).sort({ updatedAt: -1 }).select('_id').lean();
  const sessionId = session?._id.toString();
  const ownsSourceEdit = options.sourceEditOwner && sessionId && activeRequests.get(sessionId) === options.sourceEditOwner;
  if (sessionId && !ownsSourceEdit && (activeRequests.has(sessionId) || await getGlobalAiActiveState(sessionId))) {
    await ProjectMetadata.updateOne({ _id: project._id }, { $set: { draftSyncAt: new Date(Date.now() - DRAFT_SYNC_INTERVAL_MS + 60_000) } });
    return false;
  }
  return withDraftLock(project, async (current, assertCurrent) => {
    await ProjectMetadata.updateOne({ _id: project._id }, { $set: { draftSyncAt: new Date() } });
    // Source saving owns a separate, short lease. A slow static build must not
    // prevent Stop/manual Save from checkpointing newer live edits.
    const saved = await persistProjectDraft(aiProjectId, sessionId);
    if (options.expectedSourceRevision && saved.revision !== options.expectedSourceRevision) return false;
    if (!hasBuiltProjectPreview(current) && saved.checkpointId &&
        current.checkpoints?.some((checkpoint: { id: string; title?: string }) =>
          checkpoint.id === saved.checkpointId && checkpoint.title === INITIAL_TEMPLATE_CHECKPOINT_TITLE)) return false;
    if (saved.revision && current.internalPreviewRevision === saved.revision && current.internalPreviewPath) {
      if (current.internalPreviewStorageUserId) {
        await pinRunPreview(aiProjectId, saved.revision, current.internalPreviewStorageUserId, current.internalPreviewPath);
      }
      return true;
    }
    if (saved.revision) {
      const live = await RemoteExecutionService.checkLiveProject(aiProjectId);
      if (!live.success || live.unavailable) return false;
    }
    await assertCurrent();
    const { InternalPublishService } = await import('./InternalPublishService.js');
    const published = await InternalPublishService.publishInternal(aiProjectId, current.userId, options.requestId, { background: true, expectedRevision: saved.revision, assertCurrent });
    if (published) await ProjectMetadata.updateOne({ _id: project._id }, { $unset: { draftBuildError: 1, draftBuildErrorRevision: 1 } });
    return published;
  }, 'preview', ownsSourceEdit ? options.sourceEditOwner?.signal : undefined);
}

let maintenanceRunning: Promise<void> | undefined;
export function startProjectDraftMaintenance(): () => void {
  if (process.env.ROLE === 'prewarm_worker') return () => {};
  let stopped = false;
  const tick = () => {
    if (stopped || maintenanceRunning) return;
    maintenanceRunning = trackGeneration((async () => {
      const projects = await ProjectMetadata.find({ status: 'active', $and: [
        { $or: [{ hasSuccessfulBuild: true }, { 'directCodeBatch.changes.0': { $exists: true } }] },
        { $or: [{ runnerStatus: { $in: ['ready', 'active', 'idle'] } }, { activeVitePodId: { $exists: true } }] },
        { $or: [{ draftSyncAt: { $exists: false } }, { draftSyncAt: { $lt: new Date(Date.now() - DRAFT_SYNC_INTERVAL_MS) } }] },
      ] }).sort({ draftSyncAt: 1 }).limit(10).lean();
      for (const project of projects) {
        if (stopped) break;
        if (!draftRunnerReady(project) || (!hasBuiltProjectPreview(project) && !project.directCodeBatch?.changes.length)) {
          await ProjectMetadata.updateOne({ _id: project._id }, { $set: { draftSyncAt: new Date() } });
          continue;
        }
        try { await refreshProjectDraft(String(project.aiProjectId)); }
        catch { console.warn('[ProjectDraft] Background save will retry; existing preview retained.'); }
      }
    })().catch(() => console.warn('[ProjectDraft] Background maintenance unavailable.'))).finally(() => { maintenanceRunning = undefined; });
  };
  const timer = setInterval(tick, 30_000);
  timer.unref();
  return () => { stopped = true; clearInterval(timer); };
}
