import { Storage, type File } from '@google-cloud/storage';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isLocalMode } from './config.js';

let client: Storage | undefined;

/** One storage client keeps local development entirely on the emulator. */
export function createStorage(): Storage {
  if (client) return client;
  if (!isLocalMode()) return client = new Storage();
  if (process.env.NODE_ENV === 'production') throw new Error('Local storage is disabled in production');
  const apiEndpoint = process.env.BUMP_LOCAL_STORAGE_ORIGIN || process.env.STORAGE_EMULATOR_HOST || 'http://127.0.0.1:4443';
  const url = new URL(apiEndpoint);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', 'fake-gcs', 'storage'].includes(url.hostname)) {
    throw new Error('Local storage must use the configured local HTTP emulator');
  }
  // The SDK's experimental environment variable is treated as an already
  // versioned JSON API base URL. An explicit endpoint adds /storage/v1 itself.
  const emulatorHost = process.env.STORAGE_EMULATOR_HOST;
  delete process.env.STORAGE_EMULATOR_HOST;
  try {
    return client = new Storage({ projectId: 'bump-local', apiEndpoint, useAuthWithCustomEndpoint: false });
  } finally {
    if (emulatorHost !== undefined) process.env.STORAGE_EMULATOR_HOST = emulatorHost;
  }
}

interface ArtifactClaim { bucket: string; object: string; generation: string; expires: number }

function artifactSecret(): string {
  const secret = process.env.BUMP_LOCAL_ARTIFACT_SECRET;
  if (!secret || secret.length < 32) throw new Error('BUMP_LOCAL_ARTIFACT_SECRET must contain at least 32 characters');
  return secret;
}

function allowedBucket(bucket: string): boolean {
  return [process.env.GCP_BUCKET_NAME || 'bump-local-projects', process.env.GCP_PUBLISHED_BUCKET_NAME || 'bump-local-published'].includes(bucket);
}

export function verifyLocalArtifactToken(token: string): ArtifactClaim | null {
  if (!isLocalMode()) return null;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra || token.length > 8192) return null;
  const expected = createHmac('sha256', artifactSecret()).update(payload).digest();
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const claim = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as ArtifactClaim;
    if (!allowedBucket(claim.bucket) || typeof claim.object !== 'string' || !claim.object || claim.object.startsWith('/') || claim.object.split('/').includes('..') || !/^\d+$/.test(claim.generation) || !Number.isFinite(claim.expires) || claim.expires <= Date.now()) return null;
    return claim;
  } catch { return null; }
}

export async function objectReadUrl(file: File, expires = Date.now() + 5 * 60_000): Promise<string> {
  if (!isLocalMode()) {
    const [url] = await file.getSignedUrl({ version: 'v4', action: 'read', expires });
    return url;
  }
  if (!allowedBucket(file.bucket.name)) throw new Error('Local artifact bucket is not permitted');
  const [metadata] = await file.getMetadata();
  const claim: ArtifactClaim = { bucket: file.bucket.name, object: file.name, generation: String(metadata.generation), expires };
  const payload = Buffer.from(JSON.stringify(claim)).toString('base64url');
  const signature = createHmac('sha256', artifactSecret()).update(payload).digest('base64url');
  const origin = new URL(process.env.BUMP_LOCAL_ARTIFACT_ORIGIN || 'http://host.docker.internal:3101');
  if (origin.protocol !== 'http:' || origin.username || origin.password || !['host.docker.internal', '127.0.0.1', 'localhost'].includes(origin.hostname)) throw new Error('Artifact downloads must use the local API origin');
  return `${origin.origin}/api/local/artifacts/${payload}.${signature}`;
}

export async function getLocalProjectRestoreArtifact(aiProjectId: string): Promise<{ checkpointId: string; downloadUrl: string; generation: string; checksum: string }> {
  if (!isLocalMode()) throw new Error('Local restore is disabled');
  const { default: ProjectMetadata } = await import('../models/ProjectMetadata.mongoose.js');
  const { getVerifiedRestoreArtifact } = await import('../services/checkpoints/restoreArtifact.js');
  const project = await ProjectMetadata.findOne({ aiProjectId }).lean();
  if (!project?.lastCheckpointId) throw new Error('The project has no verified checkpoint');
  const artifact = await getVerifiedRestoreArtifact(project.userId, aiProjectId, project.lastCheckpointId);
  return { checkpointId: artifact.checkpointId, downloadUrl: await objectReadUrl(artifact.file), generation: artifact.generation, checksum: artifact.checksum };
}
