import type { Bucket, File } from '@google-cloud/storage';
import { storage, getBucketName, getCheckpointPrefix } from './config.js';
import { objectReadUrl } from '../../local/storage.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { legacyStorageActors, requireStorageProject, projectStoragePrefix } from '../projectStorage.js';

const CHECKPOINT_ID = /^checkpoint-\d{10,20}$/;

export interface VerifiedRestoreArtifact {
  bucket: Bucket;
  file: File;
  checkpointId: string;
  objectPath: string;
  generation: string;
  checksum: string;
  sizeBytes: number;
  manifestGeneration: string;
  storageUserId: string;
}

function checksumFromMetadata(metadata: Record<string, any>): string {
  if (metadata.crc32c) return `crc32c=${metadata.crc32c}`;
  if (metadata.md5Hash) return `md5=${metadata.md5Hash}`;
  return '';
}

export function assertCheckpointId(checkpointId: string): void {
  if (!CHECKPOINT_ID.test(checkpointId)) throw new Error('Checkpoint ID is invalid');
}

async function readVerifiedArtifact(
  bucket: Bucket,
  userId: string,
  aiProjectId: string,
  checkpointId: string
): Promise<VerifiedRestoreArtifact | null> {
  const prefix = `${getCheckpointPrefix(userId, aiProjectId)}${checkpointId}/`;
  const objectPath = `${prefix}project.tar.gz`;
  const manifestPath = `${prefix}manifest.json`;
  const file = bucket.file(objectPath);
  const manifestFile = bucket.file(manifestPath);
  const [[fileExists], [manifestExists]] = await Promise.all([file.exists(), manifestFile.exists()]);
  if (!fileExists || !manifestExists) return null;

  const [[metadata], [manifestBuffer], [manifestMetadata]] = await Promise.all([
    file.getMetadata(),
    manifestFile.download(),
    manifestFile.getMetadata()
  ]);
  const generation = String(metadata.generation || '');
  const sizeBytes = Number(metadata.size || 0);
  const checksum = checksumFromMetadata(metadata as Record<string, any>);
  const manifestGeneration = String(manifestMetadata.generation || '');
  if (!/^\d+$/.test(generation) || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || !checksum || !/^\d+$/.test(manifestGeneration)) {
    throw new Error('Checkpoint artifact metadata verification failed');
  }

  let manifest: Record<string, any>;
  try {
    manifest = JSON.parse(manifestBuffer.toString('utf8')) as Record<string, any>;
  } catch {
    throw new Error('Checkpoint manifest is invalid');
  }
  const artifact = manifest.artifact && typeof manifest.artifact === 'object'
    ? manifest.artifact as Record<string, any>
    : {};
  if (manifest.schemaVersion !== 1 || manifest.projectId !== aiProjectId || manifest.checkpointId !== checkpointId ||
      artifact.bucket !== bucket.name || artifact.object !== objectPath || String(artifact.generation || '') !== generation ||
      Number(artifact.sizeBytes || 0) !== sizeBytes || artifact.checksum !== checksum) {
    throw new Error('Checkpoint manifest does not match the immutable artifact');
  }

  return { bucket, file, checkpointId, objectPath, generation, checksum, sizeBytes, manifestGeneration, storageUserId: userId };
}

async function preserveLegacyCheckpoint(
  project: Awaited<ReturnType<typeof requireStorageProject>>,
  source: VerifiedRestoreArtifact,
): Promise<VerifiedRestoreArtifact> {
  const aiProjectId = project.aiProjectId.toString();
  const prefix = `${getCheckpointPrefix(project.userId, aiProjectId)}${source.checkpointId}/`;
  const file = source.bucket.file(`${prefix}project.tar.gz`);
  try {
    await source.bucket.file(source.objectPath, { generation: source.generation }).copy(file, {
      preconditionOpts: { ifGenerationMatch: 0 },
    });
  } catch (error: any) {
    if (error?.code !== 412) throw error;
  }
  const [metadata] = await file.getMetadata();
  if (checksumFromMetadata(metadata as Record<string, any>) !== source.checksum || Number(metadata.size) !== source.sizeBytes) {
    throw new Error('Canonical checkpoint conflicts with the legacy artifact');
  }
  const manifest = {
    schemaVersion: 1, projectId: aiProjectId, checkpointId: source.checkpointId,
    artifact: {
      bucket: source.bucket.name, object: file.name,
      generation: String(metadata.generation), sizeBytes: source.sizeBytes, checksum: source.checksum,
    },
    createdAt: new Date().toISOString(),
  };
  const sourceDirectory = source.objectPath.slice(0, source.objectPath.lastIndexOf('/') + 1);
  const history = source.bucket.file(`${sourceDirectory}chat_history.json`);
  if ((await history.exists())[0]) {
    try { await history.copy(source.bucket.file(`${prefix}chat_history.json`), { preconditionOpts: { ifGenerationMatch: 0 } }); }
    catch (error: any) { if (error?.code !== 412) throw error; }
  }
  // Publish the manifest last so another resolver cannot observe a complete
  // migration before its chat-history sidecar has been preserved.
  try {
    await source.bucket.file(`${prefix}manifest.json`).save(JSON.stringify(manifest), {
      contentType: 'application/json', resumable: false, preconditionOpts: { ifGenerationMatch: 0 },
    });
  } catch (error: any) {
    if (error?.code !== 412) throw error;
  }
  const canonical = await readVerifiedArtifact(source.bucket, project.userId, aiProjectId, source.checkpointId);
  if (!canonical) throw new Error('Canonical checkpoint verification failed');
  await ProjectMetadata.updateOne({ _id: project._id, 'checkpoints.id': source.checkpointId }, { $set: {
    'checkpoints.$.storageUserId': project.userId,
    'checkpoints.$.legacyStorageUserId': source.storageUserId,
  } });
  // Do not change a newer checkpoint or a concurrent restore's selected pointer.
  await ProjectMetadata.updateOne({
    _id: project._id, lastCheckpointId: source.checkpointId, checkpointGeneration: source.generation,
  }, { $set: {
    checkpointStorageUserId: project.userId,
    checkpointGeneration: canonical.generation,
    checkpointChecksum: canonical.checksum,
    checkpointSizeBytes: canonical.sizeBytes,
    checkpointManifestGeneration: canonical.manifestGeneration,
  } });
  return canonical;
}

async function repairCanonicalPointer(
  project: Awaited<ReturnType<typeof requireStorageProject>>,
  artifact: VerifiedRestoreArtifact,
): Promise<void> {
  const checkpoint = project.checkpoints?.find(entry => entry.id === artifact.checkpointId);
  if (checkpoint && checkpoint.storageUserId !== project.userId) {
    await ProjectMetadata.updateOne({ _id: project._id, 'checkpoints.id': artifact.checkpointId }, { $set: {
      'checkpoints.$.storageUserId': project.userId,
      ...(checkpoint.storageUserId ? { 'checkpoints.$.legacyStorageUserId': checkpoint.storageUserId } : {}),
    } });
  }
  if (project.lastCheckpointId !== artifact.checkpointId ||
      project.checkpointGeneration === artifact.generation && project.checkpointStorageUserId === project.userId) return;
  if (project.checkpointChecksum && project.checkpointChecksum !== artifact.checksum ||
      project.checkpointSizeBytes && project.checkpointSizeBytes !== artifact.sizeBytes) {
    throw new Error('Canonical checkpoint conflicts with the persisted artifact');
  }
  await ProjectMetadata.updateOne({
    _id: project._id, lastCheckpointId: artifact.checkpointId, checkpointGeneration: project.checkpointGeneration,
  }, { $set: {
    checkpointStorageUserId: project.userId,
    checkpointGeneration: artifact.generation,
    checkpointChecksum: artifact.checksum,
    checkpointSizeBytes: artifact.sizeBytes,
    checkpointManifestGeneration: artifact.manifestGeneration,
  } });
}

/** Verify first; old collaborator artifacts are preserved and copied into the owner's namespace. */
export async function getVerifiedRestoreArtifact(
  _userId: string,
  aiProjectId: string,
  checkpointId: string
): Promise<VerifiedRestoreArtifact> {
  assertCheckpointId(checkpointId);
  const project = await requireStorageProject(aiProjectId);
  const bucket = storage.bucket(getBucketName());
  const canonical = await readVerifiedArtifact(bucket, project.userId, aiProjectId, checkpointId);
  if (canonical) {
    await repairCanonicalPointer(project, canonical);
    return canonical;
  }
  const checkpoint = project.checkpoints?.find(entry => entry.id === checkpointId);
  if (!checkpoint) throw new Error('Checkpoint artifact is unavailable');
  const findArtifact = async (actors: string[]) => {
    for (const actor of actors) projectStoragePrefix(actor, aiProjectId);
    for (let offset = 0; offset < actors.length; offset += 8) {
      const artifacts = await Promise.all(actors.slice(offset, offset + 8).map(actor => readVerifiedArtifact(bucket, actor, aiProjectId, checkpointId)));
      const found = artifacts.find(artifact => artifact &&
        (project.lastCheckpointId !== checkpointId || !project.checkpointGeneration || artifact.generation === project.checkpointGeneration));
      if (found) return found;
    }
    return null;
  };
  // Persisted per-artifact ownership remains usable even after a collaborator
  // leaves the workspace or old usage records are removed.
  const hints = [...new Set([checkpoint.storageUserId, checkpoint.legacyStorageUserId])]
    .filter((value): value is string => Boolean(value) && value !== project.userId);
  const hinted = await findArtifact(hints);
  if (hinted) return preserveLegacyCheckpoint(project, hinted);
  const actors = (await legacyStorageActors(project)).filter(actor => actor !== project.userId && !hints.includes(actor));
  const found = await findArtifact(actors);
  if (found) return preserveLegacyCheckpoint(project, found);
  throw new Error('Checkpoint artifact is unavailable');
}

export async function createRestoreDownloadUrl(artifact: VerifiedRestoreArtifact): Promise<string> {
  return objectReadUrl(artifact.file);
}

/** Promote only after the runner has acknowledged and verified the selected checkpoint. */
export async function promoteRestoreArtifact(userId: string, aiProjectId: string, artifact: VerifiedRestoreArtifact): Promise<void> {
  userId = (await requireStorageProject(aiProjectId)).userId;
  const latestPath = `${projectStoragePrefix(userId, aiProjectId)}project.tar.gz`;
  await artifact.file.copy(artifact.bucket.file(latestPath));
}
