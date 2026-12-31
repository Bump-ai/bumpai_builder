import type { Bucket } from '@google-cloud/storage';
import { writePreviewManifest } from '../previewManifest.js';
import { assertSupabaseSourceBinding } from './SupabaseBuildContract.js';
import { assertSupabaseDataRequirements, dataBinding, dataRebuildRequired, parseSupabaseDataManifest, readSupabaseDataRequirements, SUPABASE_DATA_MANIFEST_MAX_BYTES, SUPABASE_DATA_ONLY_CONFIG_MARKER, type SupabaseDataGenerationContext, type SupabaseDataManifest, type SupabaseDataSourceReader } from './SupabaseDataSource.js';

export const SUPABASE_DATA_BUILD_MANIFEST = 'bump-data.json';
export type SupabaseDataBuildManifest = SupabaseDataManifest;
export interface SupabaseDataBuildRunner extends SupabaseDataSourceReader {
  writeFile(projectId: string, path: string, content: string): Promise<void>;
}
export type SupabaseDataBuildContextLoader = (aiProjectId: string, userId: string) => Promise<SupabaseDataGenerationContext>;
const loadContext: SupabaseDataBuildContextLoader = async (aiProjectId, userId) => {
  const { getSupabaseDataContext } = await import('./ProjectSupabaseDataService.js');
  return getSupabaseDataContext(aiProjectId, userId);
};
const actor = (userId?: string) => { if (!userId) throw dataRebuildRequired(); return userId; };

export function assertSupabaseDataManifest(value: unknown, expected: SupabaseDataManifest): void {
  const actual = parseSupabaseDataManifest(value);
  if (JSON.stringify(actual) !== JSON.stringify(parseSupabaseDataManifest(expected))) throw dataRebuildRequired();
}

async function verifySource(aiProjectId: string, userId: string | undefined, proof: SupabaseDataManifest, runner: SupabaseDataBuildRunner, contextLoader: SupabaseDataBuildContextLoader) {
  const context = await contextLoader(aiProjectId, actor(userId));
  assertSupabaseDataRequirements(proof, context);
  let configSource: string;
  try { configSource = await runner.readFile(aiProjectId, 'src/integrations/supabase/config.ts'); }
  catch { throw dataRebuildRequired(); }
  try { assertSupabaseSourceBinding(configSource, { version: 1, ...dataBinding(context.config) }); }
  catch { throw dataRebuildRequired(); }
  if (proof.authRequired === configSource.includes(SUPABASE_DATA_ONLY_CONFIG_MARKER)) throw dataRebuildRequired();
}

/** No database changes occur during builds or source/checkpoint restoration. */
export async function prepareSupabaseDataBuild(aiProjectId: string, userId: string | undefined, runner: SupabaseDataBuildRunner, contextLoader: SupabaseDataBuildContextLoader = loadContext): Promise<SupabaseDataManifest | null> {
  const proof = await readSupabaseDataRequirements(aiProjectId, runner);
  if (proof) await verifySource(aiProjectId, userId, proof, runner, contextLoader);
  // Explicit null prevents a stale public manifest surviving a source restore.
  await writePreviewManifest(runner, aiProjectId, `public/${SUPABASE_DATA_BUILD_MANIFEST}`, `${JSON.stringify(proof, null, 2)}\n`);
  return proof;
}

export async function verifySupabaseDataBuildCurrent(aiProjectId: string, userId: string | undefined, proof: SupabaseDataManifest | null, runner: SupabaseDataBuildRunner, contextLoader: SupabaseDataBuildContextLoader = loadContext): Promise<void> {
  const current = await readSupabaseDataRequirements(aiProjectId, runner);
  if (!current && !proof) return;
  if (!current || !proof) throw dataRebuildRequired();
  assertSupabaseDataManifest(current, proof);
  await verifySource(aiProjectId, userId, proof, runner, contextLoader);
}

export async function finalizeSupabaseDataBuild(aiProjectId: string, userId: string | undefined, proof: SupabaseDataManifest | null, runner: SupabaseDataBuildRunner, contextLoader: SupabaseDataBuildContextLoader = loadContext): Promise<void> {
  await verifySupabaseDataBuildCurrent(aiProjectId, userId, proof, runner, contextLoader);
  await runner.writeFile(aiProjectId, `dist/${SUPABASE_DATA_BUILD_MANIFEST}`, `${JSON.stringify(proof, null, 2)}\n`);
}

interface DataPublishedProject { _id?: { toString(): string } | string; aiProjectId: { toString(): string } | string }
interface DataPublishedBinding { projectRef: string; projectUrl: string; publishableKey: string }

export interface SupabaseDataPreviewSnapshot {
  /** Null is absent; undefined means an existing object has an invalid manifest. */
  manifest: unknown;
  /** Storage object generation, pinned before downloading the manifest. */
  buildRevision?: string;
}

async function readStoredDataManifestSnapshot(bucket: Bucket, name: string): Promise<SupabaseDataPreviewSnapshot> {
  const file = bucket.file(name);
  let metadata;
  try { [metadata] = await file.getMetadata(); }
  catch (error) { if (error && typeof error === 'object' && 'code' in error && Number(error.code) === 404) return { manifest: null }; throw error; }
  if (!/^\d+$/.test(String(metadata.generation))) throw new Error('Saved preview object generation is unavailable');
  const buildRevision = String(metadata.generation);
  if (!Number.isSafeInteger(Number(metadata.size)) || Number(metadata.size) <= 0 || Number(metadata.size) > SUPABASE_DATA_MANIFEST_MAX_BYTES) return { manifest: undefined, buildRevision };
  const [contents] = await bucket.file(file.name, { generation: metadata.generation }).download();
  if (contents.byteLength > SUPABASE_DATA_MANIFEST_MAX_BYTES) return { manifest: undefined, buildRevision };
  let manifest: unknown;
  try { manifest = JSON.parse(contents.toString('utf8')); }
  catch { return { manifest: undefined, buildRevision }; }
  return { manifest, buildRevision };
}

/** Inspect the exact saved preview that publication will copy, not a newer runner source. */
export async function readSupabaseDataPreviewSnapshot(project: DataPublishedProject): Promise<SupabaseDataPreviewSnapshot> {
  const [{ createStorage }, { getProjectsBucketName }, { resolveInternalPreviewPrefix, ProjectPreviewNotFoundError }] = await Promise.all([
    import('../../local/storage.js'), import('../../utils/runtimeStorageConfig.js'), import('../projectStorage.js'),
  ]);
  const bucket = createStorage().bucket(getProjectsBucketName());
  let prefix: string;
  try { prefix = await resolveInternalPreviewPrefix(String(project.aiProjectId), bucket); }
  catch (error) { if (error instanceof ProjectPreviewNotFoundError) return { manifest: null }; throw error; }
  return readStoredDataManifestSnapshot(bucket, `${prefix}${SUPABASE_DATA_BUILD_MANIFEST}`);
}

/** Backwards-compatible publication reader; this is the saved preview being published. */
export async function readPublishedSupabaseDataManifest(project: DataPublishedProject): Promise<unknown> {
  return (await readSupabaseDataPreviewSnapshot(project)).manifest;
}

export async function verifyPublishedSupabaseDataBinding(
  project: DataPublishedProject, binding: DataPublishedBinding | null, userId: string | undefined,
  readManifest: (project: DataPublishedProject) => Promise<unknown> = readPublishedSupabaseDataManifest,
  contextLoader: SupabaseDataBuildContextLoader = loadContext,
): Promise<{ used: boolean; authRequired: boolean }> {
  try {
    const value = await readManifest(project);
    if (value === null) return { used: false, authRequired: true };
    const proof = parseSupabaseDataManifest(value);
    if (!binding || (project._id && proof.projectId !== String(project._id))) throw dataRebuildRequired();
    const expected = dataBinding({ projectRef: binding.projectRef, url: binding.projectUrl, publishableKey: binding.publishableKey });
    if (Object.entries(expected).some(([key, item]) => proof[key as keyof SupabaseDataManifest] !== item)) throw dataRebuildRequired();
    assertSupabaseDataRequirements(proof, await contextLoader(String(project.aiProjectId), actor(userId)));
    return { used: true, authRequired: proof.authRequired };
  } catch { throw dataRebuildRequired(); }
}
