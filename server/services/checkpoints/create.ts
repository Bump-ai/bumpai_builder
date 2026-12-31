import { Readable } from 'stream';
import { pipeline } from 'node:stream/promises';
import type { Bucket, File } from '@google-cloud/storage';
import type { ClientSession } from 'mongoose';
import { storage, getBucketName, getCheckpointPrefix, INITIAL_TEMPLATE_CHECKPOINT_TITLE } from './config.js';
import { RemoteExecutionService } from '../RemoteExecutionService.js';
import { Session } from '../../models.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { isLocalMode } from '../../local/config.js';
import { localTemplateObjectPath } from '../../local/template.js';
import { requireStorageProject } from '../projectStorage.js';
import { randomUUID } from 'node:crypto';
import { getVerifiedRestoreArtifact } from './restoreArtifact.js';
import { commitCodeCheckpoint, resolveCodeBatch } from '../directCodeHistory.js';
import type { DirectCodeBatch } from '../../models/ProjectMetadata.mongoose.js';

export interface VerifiedCheckpoint {
  checkpointId: string;
  objectPath: string;
  generation: string;
  checksum: string;
  sizeBytes: number;
  manifestGeneration: string;
  reused?: boolean;
}

export function getInitialTemplateObjectPath(templateType: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(templateType)) {
    throw new Error('Template type is invalid');
  }
  if (templateType === 'react-vite' && isLocalMode()) return localTemplateObjectPath();

  if (templateType === 'react-vite' && process.env.RUNNER_POOL_V2 === 'true') {
    const templateVersion = process.env.RUNNER_TEMPLATE_VERSION || '';
    const digestMatch = /^sha256:([a-f0-9]{64})$/i.exec(process.env.RUNNER_TEMPLATE_DIGEST || '');
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(templateVersion) || !digestMatch) {
      throw new Error('Runner V2 template version or digest is missing or invalid');
    }
    return `templates/react-vite/${templateVersion}/${digestMatch[1].toLowerCase()}/project.tar.gz`;
  }

  return `templates/${templateType}-src.tar.gz`;
}

function verifiedObjectMetadata(metadata: Record<string, any>): Omit<VerifiedCheckpoint, 'checkpointId' | 'objectPath' | 'manifestGeneration'> {
  const generation = String(metadata.generation || '');
  const sizeBytes = Number(metadata.size || 0);
  const checksum = metadata.crc32c
    ? `crc32c=${metadata.crc32c}`
    : metadata.md5Hash ? `md5=${metadata.md5Hash}` : '';
  if (!/^\d+$/.test(generation) || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || !checksum) {
    throw new Error('Checkpoint object metadata failed generation, size, or checksum verification');
  }
  return { generation, sizeBytes, checksum };
}

async function writeManifest(
  bucket: Bucket,
  aiProjectId: string,
  checkpointId: string,
  objectPath: string,
  details: ReturnType<typeof verifiedObjectMetadata>
): Promise<string> {
  const manifestPath = `${objectPath.slice(0, objectPath.lastIndexOf('/') + 1)}manifest.json`;
  const manifest = {
    schemaVersion: 1,
    projectId: aiProjectId,
    checkpointId,
    artifact: {
      bucket: bucket.name,
      object: objectPath,
      generation: details.generation,
      sizeBytes: details.sizeBytes,
      checksum: details.checksum
    },
    createdAt: new Date().toISOString()
  };
  const file = bucket.file(manifestPath);
  await file.save(JSON.stringify(manifest), {
    contentType: 'application/json',
    resumable: false,
    preconditionOpts: { ifGenerationMatch: 0 }
  });
  const [metadata] = await file.getMetadata();
  const manifestGeneration = String(metadata.generation || '');
  if (!/^\d+$/.test(manifestGeneration) || Number(metadata.size || 0) <= 0) {
    throw new Error('Checkpoint manifest metadata verification failed');
  }
  return manifestGeneration;
}

async function copyChatHistory(bucket: Bucket, userId: string, aiProjectId: string, checkpointId: string, sessionId?: string): Promise<void> {
  if (!sessionId) return;
  const session = await Session.findById(sessionId).lean();
  if (!session?.chatHistory) return;
  await bucket.file(`${getCheckpointPrefix(userId, aiProjectId)}${checkpointId}/chat_history.json`)
    .save(JSON.stringify(session.chatHistory, null, 2), { contentType: 'application/json', resumable: false });
}

async function persistPointer(
  aiProjectId: string,
  storageUserId: string,
  checkpoint: VerifiedCheckpoint,
  timestamp: number,
  { fence, sourceRevision, title, batch, closeCodeBatch, session }: {
    fence?: { runnerId: string; leaseVersion: number };
    sourceRevision?: string;
    title?: string;
    batch?: DirectCodeBatch;
    closeCodeBatch?: boolean;
    session?: ClientSession;
  } = {},
): Promise<void> {
  const filter: Record<string, unknown> = { aiProjectId };
  if (fence) {
    filter.activeRunnerId = fence.runnerId;
    filter.runnerLeaseVersion = fence.leaseVersion;
  }
  const result = await ProjectMetadata.updateOne(
    { ...filter, ...(batch ? { 'directCodeBatch.id': batch.id, lastCheckpointId: batch.checkpointId ?? batch.beforeCheckpointId } : {}) },
    {
      $push: { checkpoints: { id: checkpoint.checkpointId, timestamp: new Date(timestamp), storageUserId, title,
        ...(batch ? { directCodeBatchId: batch.id } : {}) } },
      ...(!sourceRevision || closeCodeBatch ? { $unset: { ...(!sourceRevision ? { draftCheckpointRevision: 1 } : {}),
        ...(closeCodeBatch ? { directCodeBatch: 1 } : {}) } } : {}),
      $set: {
        ...(sourceRevision ? { draftCheckpointRevision: sourceRevision } : {}),
        ...(batch && !closeCodeBatch ? { directCodeBatch: { ...batch, checkpointId: checkpoint.checkpointId } } : {}),
        lastCheckpointId: checkpoint.checkpointId,
        checkpointStorageUserId: storageUserId,
        lastCheckpointAt: new Date(timestamp),
        checkpointGeneration: checkpoint.generation,
        checkpointChecksum: checkpoint.checksum,
        checkpointSizeBytes: checkpoint.sizeBytes,
        checkpointManifestGeneration: checkpoint.manifestGeneration
      }
    }, session ? { session } : undefined
  );
  if (result.modifiedCount !== 1) throw new Error('Checkpoint pointer update lost the project runner fence');

  const query = ProjectMetadata.findOne(filter)
    .select('lastCheckpointId checkpointGeneration checkpointChecksum checkpointSizeBytes checkpointManifestGeneration');
  const persisted = await (session ? query.session(session) : query).lean();
  if (!persisted || persisted.lastCheckpointId !== checkpoint.checkpointId ||
      persisted.checkpointGeneration !== checkpoint.generation ||
      persisted.checkpointChecksum !== checkpoint.checksum ||
      persisted.checkpointSizeBytes !== checkpoint.sizeBytes ||
      persisted.checkpointManifestGeneration !== checkpoint.manifestGeneration) {
    throw new Error('Checkpoint database pointer verification failed');
  }
}

async function verifyCheckpointFile(
  bucket: Bucket,
  file: File,
  aiProjectId: string,
  checkpointId: string,
  objectPath: string
): Promise<VerifiedCheckpoint> {
  const [metadata] = await file.getMetadata();
  const details = verifiedObjectMetadata(metadata as Record<string, any>);
  const manifestGeneration = await writeManifest(bucket, aiProjectId, checkpointId, objectPath, details);
  return { checkpointId, objectPath, ...details, manifestGeneration };
}

export async function writeSourceCheckpoint(userId: string, aiProjectId: string, source: Readable) {
  const bucket = storage.bucket(getBucketName());
  const checkpointId = `checkpoint-${Date.now()}`;
  const objectPath = `${getCheckpointPrefix(userId, aiProjectId)}${checkpointId}/project.tar.gz`;
  const file = bucket.file(objectPath);
  await pipeline(source, file.createWriteStream({ contentType: 'application/gzip', resumable: false, preconditionOpts: { ifGenerationMatch: 0 } }));
  return verifyCheckpointFile(bucket, file, aiProjectId, checkpointId, objectPath);
}

export async function initializeImportedCheckpoint(userId: string, aiProjectId: string, source: Readable) {
  const checkpoint = await writeSourceCheckpoint(userId, aiProjectId, source);
  const bucket = storage.bucket(getBucketName());
  await bucket.file(checkpoint.objectPath).copy(bucket.file(`projects/user-${userId.replace(/\|/g, '_')}/project-${aiProjectId}/project.tar.gz`));
  await persistPointer(aiProjectId, userId, checkpoint, Date.now(), { title: 'Imported project source' });
}

export async function createInitialTemplateCheckpoint(
  userId: string,
  aiProjectId: string,
  sessionId: string,
  templateType = 'react-vite'
): Promise<VerifiedCheckpoint> {
  userId = (await requireStorageProject(aiProjectId)).userId;
  const timestamp = Date.now();
  const checkpointId = `checkpoint-${timestamp}`;
  const safeUserId = userId.replace(/\|/g, '_');
  const bucket = storage.bucket(getBucketName());
  const sourceTemplatePath = getInitialTemplateObjectPath(templateType);
  const projectObjectPath = `projects/user-${safeUserId}/project-${aiProjectId}/project.tar.gz`;
  const checkpointObjectPath = `checkpoints/user-${safeUserId}/project-${aiProjectId}/${checkpointId}/project.tar.gz`;

  const sourceFile = bucket.file(sourceTemplatePath);
  const [exists] = await sourceFile.exists();
  if (!exists) throw new Error(`Base template not found at ${sourceTemplatePath}`);

  await sourceFile.copy(bucket.file(projectObjectPath));
  const checkpointFile = bucket.file(checkpointObjectPath);
  await sourceFile.copy(checkpointFile);
  const checkpoint = await verifyCheckpointFile(bucket, checkpointFile, aiProjectId, checkpointId, checkpointObjectPath);
  await copyChatHistory(bucket, userId, aiProjectId, checkpointId, sessionId);
  await persistPointer(aiProjectId, userId, checkpoint, timestamp, { title: INITIAL_TEMPLATE_CHECKPOINT_TITLE });
  console.log(`[CheckpointService] Initial template checkpoint verified: ${checkpointId}`);
  return checkpoint;
}

export async function createCheckpoint(
  userId: string,
  _projectId: string,
  aiProjectId: string,
  sessionId?: string,
  { closeCodeBatch = false }: { closeCodeBatch?: boolean } = {},
): Promise<VerifiedCheckpoint> {
  const project = await ProjectMetadata.findOne({ aiProjectId }).lean();
  userId = (await requireStorageProject(aiProjectId)).userId;
  const timestamp = Date.now();
  const checkpointId = `checkpoint-${timestamp}`;
  const safeUserId = userId.replace(/\|/g, '_');
  const projectObjectPath = `projects/user-${safeUserId}/project-${aiProjectId}/project.tar.gz`;
  const checkpointObjectPath = `checkpoints/user-${safeUserId}/project-${aiProjectId}/${checkpointId}/project.tar.gz`;
  const identity = await RemoteExecutionService.getControlIdentity(aiProjectId);
  const fence = identity.runnerId && identity.leaseVersion
    ? { runnerId: identity.runnerId, leaseVersion: identity.leaseVersion }
    : undefined;
  const readRevision = async () => {
    try { return (await RemoteExecutionService.sourceState(aiProjectId)).revision; }
    catch (error) {
      // Older runners still need a recovery archive; other failures must retry.
      if (!String(error).includes('source/state, 404')) throw error;
      return undefined;
    }
  };
  const sourceRevision = await readRevision();
  const batch = project && await resolveCodeBatch(project);
  if (sourceRevision && project?.draftCheckpointRevision === sourceRevision && project.lastCheckpointId) {
    // Verify the immutable archive even on shutdown. A saved hash alone is not
    // evidence that its recovery object still exists and matches its manifest.
    const existing = await getVerifiedRestoreArtifact(userId, aiProjectId, project.lastCheckpointId);
    if (await readRevision() !== sourceRevision) throw new Error('Source changed while verifying its checkpoint. Retry.');
    const verified = await ProjectMetadata.updateOne({
      aiProjectId, lastCheckpointId: existing.checkpointId, draftCheckpointRevision: sourceRevision,
      checkpointGeneration: existing.generation, checkpointChecksum: existing.checksum,
      checkpointSizeBytes: existing.sizeBytes, checkpointManifestGeneration: existing.manifestGeneration,
      ...(fence ? { activeRunnerId: fence.runnerId, runnerLeaseVersion: fence.leaseVersion } : {}),
      ...(batch ? { 'directCodeBatch.id': batch.id } : {}),
    }, { $set: { lastCheckpointAt: new Date() },
      ...(batch && closeCodeBatch ? { $unset: { directCodeBatch: 1 } } : {}) });
    if (verified.matchedCount !== 1) throw new Error('Checkpoint reuse lost its project runner fence');
    return { checkpointId: existing.checkpointId, objectPath: existing.objectPath, generation: existing.generation,
      checksum: existing.checksum, sizeBytes: existing.sizeBytes, manifestGeneration: existing.manifestGeneration, reused: true };
  }
  const archivePath = `/tmp/checkpoint-${randomUUID()}.tar.gz`;
  let archiveCreated = false;

  try {
    const archive = await RemoteExecutionService.exec(
      aiProjectId,
      `tar -czf ${archivePath} --exclude="node_modules" --exclude="dist" --exclude=".next" -C /app .`
    );
    if (!archive.success) throw new Error('Runner source archive could not be created.');
    archiveCreated = true;

    const response = await fetch(`${identity.baseUrl}/_agent/download?path=${archivePath}`, {
      headers: identity.headers,
      signal: AbortSignal.timeout(5 * 60 * 1000)
    });
    if (!response.ok || !response.body) throw new Error(`Runner checkpoint download failed with status ${response.status}`);

    const bucket = storage.bucket(getBucketName());
    const fileLatest = bucket.file(projectObjectPath);
    const checkpointFile = bucket.file(checkpointObjectPath);
    const sourceStream = Readable.fromWeb(response.body as any);
    await new Promise<void>((resolve, reject) => {
      sourceStream.pipe(checkpointFile.createWriteStream({ contentType: 'application/gzip', resumable: false, preconditionOpts: { ifGenerationMatch: 0 } }))
        .on('finish', resolve)
        .on('error', reject);
    });

    const checkpoint = await verifyCheckpointFile(bucket, checkpointFile, aiProjectId, checkpointId, checkpointObjectPath);
    if (sourceRevision && await readRevision() !== sourceRevision) throw new Error('Source changed while saving its checkpoint. Retry.');
    await checkpointFile.copy(fileLatest);
    await copyChatHistory(bucket, userId, aiProjectId, checkpointId, batch?.sessionId ?? sessionId);
    if (project && batch?.changes.length) {
      await commitCodeCheckpoint(project, batch, checkpointId, sourceRevision, new Date(timestamp), (session, title) =>
        persistPointer(aiProjectId, userId, checkpoint, timestamp, { fence, sourceRevision, title, batch, closeCodeBatch, session }));
    } else {
      await persistPointer(aiProjectId, userId, checkpoint, timestamp, { fence, sourceRevision, closeCodeBatch: Boolean(batch) });
    }
    console.log(`[CheckpointService] Checkpoint artifact, manifest, and pointer verified: ${checkpointId}`);
    return checkpoint;
  } finally {
    if (archiveCreated) {
      await RemoteExecutionService.exec(aiProjectId, `rm -f ${archivePath}`).catch(() => {
        console.warn('[CheckpointService] Temporary runner archive cleanup will be retried with runner cleanup');
      });
    }
  }
}
