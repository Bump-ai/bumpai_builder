import { createHash, randomUUID } from 'node:crypto';
import mongoose, { type ClientSession } from 'mongoose';
import ProjectMetadata, { type DirectCodeBatch, type DirectCodeChange, type IProjectMetadata } from '../models/ProjectMetadata.mongoose.js';
import BuilderRunRevision from '../models/BuilderRunRevision.mongoose.js';
import { Session } from '../models.js';
import { RemoteExecutionService } from './RemoteExecutionService.js';
import { runPreviewId } from './projectStorage.js';
import { sendToSession } from './SocketManager.js';

type Project = Pick<IProjectMetadata, '_id' | 'aiProjectId' | 'lastCheckpointId' | 'directCodeBatch' |
  'checkpoints' | 'internalPreviewPath' | 'internalPreviewRevision' | 'internalPreviewStorageUserId'>;

const hash = (content: string) => createHash('sha256').update(content).digest('hex');

export function newCodeBatch(sessionId: string, beforeCheckpointId: string): DirectCodeBatch {
  return { id: `direct-code-${randomUUID()}`, sessionId, beforeCheckpointId, startedAt: new Date(), changes: [] };
}

export function pendingCodeChange(path: string, before: string, after: string): DirectCodeChange {
  return { path, before: hash(before), after: hash(after) };
}

export function settleCodeChange(batch: DirectCodeBatch, applied: boolean): DirectCodeBatch {
  const { pending, ...settled } = batch;
  if (!applied || !pending) return settled;
  const original = batch.changes.find(change => change.path === pending.path);
  return { ...settled, changes: [...batch.changes.filter(change => change.path !== pending.path),
    { ...pending, before: original?.before ?? pending.before }] };
}

/** A crash after the runner's write can leave a pending intent. Compare the
 * actual bytes before including it in a recovery checkpoint. */
export async function resolveCodeBatch(project: Project): Promise<DirectCodeBatch | undefined> {
  const batch = project.directCodeBatch;
  if (!batch) return;
  if ((batch.checkpointId ?? batch.beforeCheckpointId) !== project.lastCheckpointId) {
    throw new Error('Code edit history lost its checkpoint baseline.');
  }
  if (!batch.pending) return batch;
  const current = await RemoteExecutionService.readFile(String(project.aiProjectId), batch.pending.path);
  return settleCodeChange(batch, hash(current) === batch.pending.after);
}

function codeTitle(count: number) {
  return count === 0 ? 'Reverted Code edits' : `Edited ${count} ${count === 1 ? 'file' : 'files'} in Code`;
}

/** Commit the checkpoint pointer, diff baseline and single chat entry together.
 * Storage has already verified the immutable archive before this runs. */
export async function commitCodeCheckpoint(project: Project, batch: DirectCodeBatch, checkpointId: string,
  sourceRevision: string | undefined, stamp: Date, writePointer: (session: ClientSession, title: string) => Promise<void>) {
  const projectId = String(project.aiProjectId);
  const paths = batch.changes.filter(change => change.before !== change.after).map(change => change.path).sort();
  const title = codeTitle(paths.length);
  const message = { role: 'assistant', requestId: batch.id, stepId: batch.id, timestamp: batch.startedAt,
    content: 'Open Details to review the changes saved from the Code tab.' };
  const previewId = project.internalPreviewStorageUserId && project.internalPreviewPath &&
    runPreviewId(projectId, project.internalPreviewStorageUserId, project.internalPreviewPath);
  const tx = await mongoose.startSession();
  try {
    await tx.withTransaction(async () => {
      await writePointer(tx, title);
      const prior = batch.checkpointId;
      if (prior) {
        // Only an entry explicitly belonging to this batch can be replaced.
        const shared = await BuilderRunRevision.exists({ projectId, requestId: { $ne: batch.id },
          $or: [{ beforeCheckpointId: prior }, { afterCheckpointId: prior }] }).session(tx);
        if (!shared) await ProjectMetadata.updateOne({ _id: project._id },
          { $pull: { checkpoints: { id: prior, directCodeBatchId: batch.id } } }, { session: tx });
      }
      await BuilderRunRevision.updateOne({ projectId, requestId: batch.id }, {
        $set: { title, afterCheckpointId: checkpointId, finishedAt: stamp, directCodePaths: paths,
          ...(sourceRevision ? { sourceRevision } : {}) },
        ...(!sourceRevision ? { $unset: { sourceRevision: 1 } } : {}),
        $setOnInsert: { sessionId: batch.sessionId, startedAt: batch.startedAt, beforeCheckpointId: batch.beforeCheckpointId,
          outcome: 'completed', creditsUsed: 0, ...(previewId ? { previewId, previewStorageUserId: project.internalPreviewStorageUserId,
            previewSourceRevision: project.internalPreviewRevision } : {}) },
      }, { upsert: true, session: tx });
      await Session.updateOne({ _id: batch.sessionId, 'chatHistory.stepId': { $ne: batch.id } },
        { $push: { chatHistory: message }, $set: { lastUpdated: stamp } }, { session: tx });
    });
  } finally { await tx.endSession(); }
  sendToSession(batch.sessionId, { type: 'direct_code_saved', requestId: batch.id,
    runCard: { title, savedSource: true, revision: checkpointId, fileCount: paths.length },
    messages: [{ id: batch.id, requestId: batch.id, sender: 'ai', kind: 'message', text: message.content, timestamp: batch.startedAt.toISOString() }],
  });
}
