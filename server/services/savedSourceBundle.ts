import { cacheSourceBundle, readCachedSourceBundle, sourceObjectPaths, buildSourceBundleFromTar, SOURCE_ARCHIVE_MAX_BYTES, type SourceBundle } from './sourceBundle.js';
import { storage, getBucketName } from './checkpoints/config.js';
import { getVerifiedRestoreArtifact } from './checkpoints/restoreArtifact.js';
import { ProjectSourceError } from './projectFileSource.js';

type SavedSourceProject = {
  userId: string;
  aiProjectId: { toString(): string };
  lastCheckpointId?: string;
  checkpointGeneration?: string;
};

// A sleeping project's selected-file reads reuse the verified saved bundle on
// this core pod. Bound memory to two filtered bundles and expire after a minute.
const savedSourceLoads = new Map<string, { expires: number; loading: Promise<SourceBundle> }>();
export function loadSavedSourceBundle(project: SavedSourceProject): Promise<SourceBundle> {
  const key = `${project.userId}:${project.aiProjectId}:${project.lastCheckpointId || ''}:${project.checkpointGeneration || ''}`;
  const cached = savedSourceLoads.get(key);
  if (cached && cached.expires > Date.now()) return cached.loading;
  savedSourceLoads.delete(key);
  while (savedSourceLoads.size >= 2) savedSourceLoads.delete(savedSourceLoads.keys().next().value!);
  const loading = buildSavedSourceBundle(project);
  const entry = { expires: Date.now() + 60_000, loading };
  savedSourceLoads.set(key, entry);
  void loading.catch(() => { if (savedSourceLoads.get(key) === entry) savedSourceLoads.delete(key); });
  return loading;
}

async function buildSavedSourceBundle(projectMetadata: SavedSourceProject): Promise<SourceBundle> {
  if (!projectMetadata.lastCheckpointId && !projectMetadata.checkpointGeneration) throw new ProjectSourceError('Project source checkpoint is not ready yet.', 409);
  const projectId = projectMetadata.aiProjectId.toString();
  const checkpointId = projectMetadata.lastCheckpointId || null;
  const artifact = checkpointId ? await getVerifiedRestoreArtifact(projectMetadata.userId, projectId, checkpointId) : null;
  const generation = artifact?.generation || String(projectMetadata.checkpointGeneration || '');
  const paths = sourceObjectPaths(projectMetadata.userId, projectId, checkpointId);
  const cached = await readCachedSourceBundle(paths.bundle, generation);
  if (cached) return cached;
  const archive = artifact?.file || storage.bucket(getBucketName()).file(paths.archive);
  const [metadata] = await archive.getMetadata();
  const archiveSize = Number(metadata.size || 0);
  if (!Number.isSafeInteger(archiveSize) || archiveSize <= 0) throw new ProjectSourceError('Project source checkpoint is unavailable.', 404);
  if (archiveSize > SOURCE_ARCHIVE_MAX_BYTES) throw new ProjectSourceError('Project source is too large to inspect safely.', 413);
  const bundle = await buildSourceBundleFromTar(archive.createReadStream(), projectId, checkpointId, generation);
  await cacheSourceBundle(paths.bundle, bundle);
  return bundle;
}
