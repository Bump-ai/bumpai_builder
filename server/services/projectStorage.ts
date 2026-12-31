import ProjectMetadata, { type ICheckpointMeta, type IProjectMetadata, type ISharedUser } from '../models/ProjectMetadata.mongoose.js';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import { TokenUsage } from '../models/TokenUsage.mongoose.js';
import CreditReservation from '../models/CreditReservation.mongoose.js';
import BuilderRunRevision from '../models/BuilderRunRevision.mongoose.js';
import type { Bucket } from '@google-cloud/storage';

export const MAX_LEGACY_STORAGE_ACTORS = 128;

/** Every known preview object was absent; distinct from storage or metadata failures. */
export class ProjectPreviewNotFoundError extends Error {
  constructor() { super('Project preview is unavailable'); }
}

export type StorageProject = Pick<IProjectMetadata,
  '_id' | 'aiProjectId' | 'userId' | 'creatorId' | 'workspaceId' | 'sharedWith' | 'checkpoints' |
  'lastCheckpointId' | 'checkpointStorageUserId' | 'checkpointGeneration' | 'checkpointChecksum' |
  'checkpointSizeBytes' | 'checkpointManifestGeneration' | 'internalPreviewStorageUserId' | 'internalPreviewPath' | 'internalPreviewPreviousPath'>;

export async function requireStorageProject(aiProjectId: string): Promise<StorageProject> {
  const project = await ProjectMetadata.findOne({ aiProjectId }).lean();
  if (!project?.userId) throw new Error('Project storage owner is unavailable');
  projectStoragePrefix(project.userId, aiProjectId);
  return project;
}

export function projectStoragePrefix(userId: string, aiProjectId: string): string {
  if (!userId || /[\\/\u0000]/.test(userId)) throw new Error('Project storage identity is invalid');
  return `projects/user-${userId.replace(/\|/g, '_')}/project-${aiProjectId}/`;
}

/** Discover only identities already associated with this project; never scan a bucket. */
export async function legacyStorageActors(project: StorageProject): Promise<string[]> {
  const ids = [project._id, project.aiProjectId];
  const [usage, reservations, members] = await Promise.all([
    TokenUsage.aggregate<{ _id: string }>([
      { $match: { projectId: { $in: ids } } },
      { $group: { _id: '$userId' } },
      { $limit: MAX_LEGACY_STORAGE_ACTORS + 1 },
    ]).option({ maxTimeMS: 3000 }),
    CreditReservation.aggregate<{ _id: string }>([
      { $match: { projectId: project._id } },
      { $group: { _id: '$memberId' } },
      { $limit: MAX_LEGACY_STORAGE_ACTORS + 1 },
    ]).option({ maxTimeMS: 3000 }),
    project.workspaceId
      ? WorkspaceMember.find({ workspaceId: project.workspaceId }).select('userId')
        .limit(MAX_LEGACY_STORAGE_ACTORS + 1).maxTimeMS(3000).lean()
      : [],
  ]);
  const actors = [...new Set([
    project.userId, project.creatorId, project.internalPreviewStorageUserId,
    ...(project.checkpoints?.flatMap((checkpoint: ICheckpointMeta) => [checkpoint.storageUserId, checkpoint.legacyStorageUserId]) || []),
    ...(project.sharedWith?.map((member: ISharedUser) => member.userId) || []),
    ...usage.map((record: { _id: string }) => record._id),
    ...reservations.map((record: { _id: string }) => record._id),
    ...members.map((member: { userId: string }) => member.userId),
  ].filter((id): id is string => typeof id === 'string' && Boolean(id)))];
  if (actors.length > MAX_LEGACY_STORAGE_ACTORS) {
    throw new Error('Legacy project storage has too many candidate owners to resolve automatically');
  }
  for (const actor of actors) projectStoragePrefix(actor, project.aiProjectId.toString());
  return actors;
}

export function runPreviewId(aiProjectId: string, storageUserId: string, previewPath: string): string | undefined {
  const prefix = `${projectStoragePrefix(storageUserId, aiProjectId)}preview/versions/`;
  if (!previewPath.startsWith(prefix)) return;
  const id = previewPath.slice(prefix.length);
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/$/.test(id)) return;
  return id.replace(/[-/]/g, '');
}

export async function pinRunPreview(
  aiProjectId: string, revision: string, storageUserId: string, previewPath: string,
) {
  const previewId = runPreviewId(aiProjectId, storageUserId, previewPath);
  if (!previewId) return;
  await BuilderRunRevision.updateMany({
    projectId: aiProjectId, sourceRevision: revision, outcome: 'completed',
    $or: [{ previewId: { $exists: false } }, { directCodePaths: { $exists: true }, previewSourceRevision: { $ne: revision } }],
  }, { $set: { previewId, previewStorageUserId: storageUserId, previewSourceRevision: revision } });
}

export async function resolveRunPreviewPrefix(aiProjectId: string, previewId: string): Promise<string | null> {
  if (!/^[a-f0-9]{32}$/.test(previewId)) return null;
  const run = await BuilderRunRevision.findOne({ projectId: aiProjectId, previewId })
    .select('previewStorageUserId').lean();
  if (!run?.previewStorageUserId) return null;
  const directory = [previewId.slice(0, 8), previewId.slice(8, 12), previewId.slice(12, 16),
    previewId.slice(16, 20), previewId.slice(20)].join('-');
  return `${projectStoragePrefix(run.previewStorageUserId, aiProjectId)}preview/versions/${directory}/`;
}

/** Select one preview directory, including when a collaborator made the last build. */
export async function resolveInternalPreviewPrefix(aiProjectId: string, bucket: Bucket): Promise<string> {
  const project = await requireStorageProject(aiProjectId);
  if (project.internalPreviewPath && project.internalPreviewStorageUserId) {
    const base = `${projectStoragePrefix(project.internalPreviewStorageUserId, aiProjectId)}preview/versions/`;
    if (!project.internalPreviewPath.startsWith(base) || !/^[a-f0-9-]{36}\/$/.test(project.internalPreviewPath.slice(base.length))) throw new Error('Invalid static preview storage pointer');
    return project.internalPreviewPath;
  }
  if (project.internalPreviewStorageUserId) {
    return `${projectStoragePrefix(project.internalPreviewStorageUserId, aiProjectId)}preview/`;
  }
  const actors = await legacyStorageActors(project);
  const candidates: Array<{ userId: string; prefix: string; updated: number }> = [];
  // Limit concurrent metadata requests even for a large shared workspace.
  for (let offset = 0; offset < actors.length; offset += 8) {
    await Promise.all(actors.slice(offset, offset + 8).map(async userId => {
      const prefix = `${projectStoragePrefix(userId, aiProjectId)}preview/`;
      try {
        const [metadata] = await bucket.file(`${prefix}index.html`).getMetadata();
        const updated = Date.parse(String(metadata.updated || metadata.timeCreated || ''));
        if (!Number.isFinite(updated)) throw new Error('Legacy preview timestamp is unavailable');
        candidates.push({ userId, prefix, updated });
      } catch (error: any) {
        if (error?.code !== 404) throw error;
      }
    }));
  }
  candidates.sort((left, right) => right.updated - left.updated || left.userId.localeCompare(right.userId));
  const selected = candidates[0];
  if (!selected) throw new ProjectPreviewNotFoundError();
  // A concurrent successful build owns the pointer once it has published.
  const persisted = await ProjectMetadata.findOneAndUpdate({
    _id: project._id,
    $or: [{ internalPreviewStorageUserId: { $exists: false } }, { internalPreviewStorageUserId: null }],
  }, { $set: { internalPreviewStorageUserId: selected.userId } }, { new: true }).lean();
  if (persisted) return selected.prefix;
  const current = await requireStorageProject(aiProjectId);
  if (!current.internalPreviewStorageUserId) throw new Error('Project preview changed while resolving storage');
  if (current.internalPreviewPath) return resolveInternalPreviewPrefix(aiProjectId, bucket);
  return `${projectStoragePrefix(current.internalPreviewStorageUserId, aiProjectId)}preview/`;
}
