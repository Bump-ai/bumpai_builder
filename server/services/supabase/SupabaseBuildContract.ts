import { createHash } from 'node:crypto';
import { writePreviewManifest } from '../previewManifest.js';
import type { Bucket } from '@google-cloud/storage';
import { isLocalMode } from '../../local/config.js';
import { isInviteCapableAuthClient, publicAuthConfig, type PublicSupabaseAuthConfig } from './auth-template/index.js';
import { SupabaseError } from './policy.js';
import { SUPABASE_DATA_ONLY_CONFIG_MARKER } from './SupabaseDataSource.js';

export const SUPABASE_BUILD_MANIFEST = 'bump-auth.json';
const CONFIG_PATH = 'src/integrations/supabase/config.ts';
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export interface SupabaseBuildManifest {
  version: 1;
  projectRef: string;
  url: string;
  keyFingerprint: string;
  bindingFingerprint: string;
  capabilities?: { invite: 1 };
}

interface BuildRunner {
  readFile(projectId: string, path: string): Promise<string>;
  writeFile(projectId: string, path: string, content: string): Promise<void>;
  listFiles(projectId: string, path: string, recursive: boolean): Promise<string[]>;
}

type ConfigLoader = (aiProjectId: string) => Promise<PublicSupabaseAuthConfig | null>;
const loadConfig: ConfigLoader = async (aiProjectId) => {
  const { getGenerationSupabaseConfig } = await import('./ProjectSupabaseService.js');
  return getGenerationSupabaseConfig(aiProjectId);
};

function rebuildRequired(): SupabaseError {
  return new SupabaseError('This app was built with a different or missing Supabase connection. Ask Bump to set up authentication again and rebuild before publishing.', 'SUPABASE_AUTH_REBUILD_REQUIRED', 409);
}

export function supabaseBuildManifest(config: PublicSupabaseAuthConfig): SupabaseBuildManifest {
  const safe = publicAuthConfig(config, 'build');
  const binding = { projectRef: safe.projectRef, url: safe.url, publishableKey: safe.publishableKey };
  return {
    version: 1,
    projectRef: safe.projectRef,
    url: safe.url,
    keyFingerprint: sha256(safe.publishableKey),
    bindingFingerprint: sha256(JSON.stringify(binding)),
  };
}

export function assertSupabaseManifest(value: unknown, expected: SupabaseBuildManifest): void {
  if (!validBuildManifest(value)) throw rebuildRequired();
  const actual = value;
  if (actual.version !== expected.version || actual.projectRef !== expected.projectRef || actual.url !== expected.url ||
      actual.keyFingerprint !== expected.keyFingerprint || actual.bindingFingerprint !== expected.bindingFingerprint) throw rebuildRequired();
  if (expected.capabilities?.invite === 1 && actual.capabilities?.invite !== 1) throw rebuildRequired();
}

export function assertSupabaseSourceBinding(source: string, expected: SupabaseBuildManifest): void {
  try {
    if (source.length > 32_768) throw rebuildRequired();
    const match = source.match(/export\s+const\s+supabaseConfig\s*=\s*(\{[\s\S]*\})\s+as\s+const\s*;?\s*$/);
    if (!match) throw rebuildRequired();
    const config = JSON.parse(match[1]);
    const expectedBinding = { ...expected };
    delete expectedBinding.capabilities;
    assertSupabaseManifest(supabaseBuildManifest(config), expectedBinding);
  } catch {
    throw rebuildRequired();
  }
}

async function readSourceConfig(aiProjectId: string, runner: BuildRunner): Promise<string | null> {
  const files = (await runner.listFiles(aiProjectId, 'src', true)).map(file => file.replace(/^\.\//, '').replace(/^\/app\//, ''));
  return files.includes(CONFIG_PATH) ? runner.readFile(aiProjectId, CONFIG_PATH) : null;
}

/** The public copy survives Vite's second, relative-base preview build. */
export async function prepareSupabaseBuild(aiProjectId: string, runner: BuildRunner, configLoader: ConfigLoader = loadConfig): Promise<SupabaseBuildManifest | null> {
  const config = await configLoader(aiProjectId);
  const source = await readSourceConfig(aiProjectId, runner);
  if (source === null) {
    await writePreviewManifest(runner, aiProjectId, `public/${SUPABASE_BUILD_MANIFEST}`, 'null\n');
    return null;
  }
  if (!config) throw rebuildRequired();
  const proof = supabaseBuildManifest(config);
  assertSupabaseSourceBinding(source, proof);
  if (source.includes(SUPABASE_DATA_ONLY_CONFIG_MARKER)) {
    await writePreviewManifest(runner, aiProjectId, `public/${SUPABASE_BUILD_MANIFEST}`, 'null\n');
    return null;
  }
  if (await runnerSupportsInvites(aiProjectId, runner)) proof.capabilities = { invite: 1 };
  await writePreviewManifest(runner, aiProjectId, `public/${SUPABASE_BUILD_MANIFEST}`, `${JSON.stringify(proof, null, 2)}\n`);
  return proof;
}

/** A reconnect during compilation must not stamp the old build as current. */
export async function verifySupabaseBuildCurrent(aiProjectId: string, proof: SupabaseBuildManifest | null, runner: BuildRunner, configLoader: ConfigLoader = loadConfig): Promise<void> {
  const current = await configLoader(aiProjectId);
  const source = await readSourceConfig(aiProjectId, runner);
  if (!proof && source === null) return;
  if (source === null) throw rebuildRequired();
  if (!proof && current) {
    assertSupabaseSourceBinding(source, supabaseBuildManifest(current));
    if (source.includes(SUPABASE_DATA_ONLY_CONFIG_MARKER)) return;
  }
  if (!proof || !current) throw rebuildRequired();
  assertSupabaseManifest(proof, supabaseBuildManifest(current));
  assertSupabaseSourceBinding(source, proof);
  if (proof.capabilities?.invite === 1 && !await runnerSupportsInvites(aiProjectId, runner)) throw rebuildRequired();
}

export async function finalizeSupabaseBuild(aiProjectId: string, proof: SupabaseBuildManifest | null, runner: BuildRunner, configLoader: ConfigLoader = loadConfig): Promise<void> {
  await verifySupabaseBuildCurrent(aiProjectId, proof, runner, configLoader);
  if (proof) await runner.writeFile(aiProjectId, `dist/${SUPABASE_BUILD_MANIFEST}`, `${JSON.stringify(proof, null, 2)}\n`);
  else await runner.writeFile(aiProjectId, `dist/${SUPABASE_BUILD_MANIFEST}`, 'null\n');
}

interface PublishedBinding { projectRef: string; projectUrl: string; publishableKey: string }
interface PublishedProject { aiProjectId: { toString(): string } | string; hasSuccessfulBuild?: boolean }
interface InvitePublishedProject extends PublishedProject {
  publishedUrl?: string;
  publishedSubdomain?: string;
  publishedEnvironment?: string;
  publishVisibility?: string;
}

async function runnerSupportsInvites(aiProjectId: string, runner: BuildRunner): Promise<boolean> {
  try { return await isInviteCapableAuthClient(await runner.readFile(aiProjectId, 'src/integrations/supabase/client.ts')); }
  catch { return false; }
}

export interface SupabaseAppAuthState {
  status: 'not_installed' | 'installed' | 'needs_rebuild' | 'unknown';
}

function validBuildManifest(value: unknown): value is SupabaseBuildManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = value as Partial<SupabaseBuildManifest>;
  const fields = ['version', 'projectRef', 'url', 'keyFingerprint', 'bindingFingerprint'];
  const optional = actual.capabilities !== undefined;
  if (Object.keys(value).length !== fields.length + Number(optional) || fields.some(field => !Object.hasOwn(value, field)) ||
      Object.keys(value).some(field => !fields.includes(field) && field !== 'capabilities')) return false;
  if (optional && (!actual.capabilities || typeof actual.capabilities !== 'object' || Array.isArray(actual.capabilities) ||
      Object.keys(actual.capabilities).length !== 1 || actual.capabilities.invite !== 1)) return false;
  if (actual.version !== 1 || typeof actual.projectRef !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(actual.projectRef) ||
      typeof actual.url !== 'string' || typeof actual.keyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(actual.keyFingerprint) ||
      typeof actual.bindingFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(actual.bindingFingerprint)) return false;
  try {
    const url = new URL(actual.url);
    return ['http:', 'https:'].includes(url.protocol) && url.origin === actual.url;
  } catch { return false; }
}

async function readPublishedManifest(project: PublishedProject): Promise<unknown> {
  const [{ createStorage }, { getProjectsBucketName }, { resolveInternalPreviewPrefix }] = await Promise.all([
    import('../../local/storage.js'), import('../../utils/runtimeStorageConfig.js'), import('../projectStorage.js'),
  ]);
  const bucket = createStorage().bucket(getProjectsBucketName());
  const prefix = await resolveInternalPreviewPrefix(String(project.aiProjectId), bucket);
  return readStoredManifest(bucket, `${prefix}${SUPABASE_BUILD_MANIFEST}`);
}

async function readStoredManifest(bucket: Bucket, name: string): Promise<unknown> {
  const file = bucket.file(name);
  let metadata;
  try { [metadata] = await file.getMetadata(); }
  catch (error) {
    // A missing manifest is different from unavailable storage or a generation
    // disappearing between metadata and download while a preview is replaced.
    if (error && typeof error === 'object' && 'code' in error && Number(error.code) === 404) return null;
    throw error;
  }
  if (!Number.isSafeInteger(Number(metadata.size)) || Number(metadata.size) <= 0 || Number(metadata.size) > 4096) throw rebuildRequired();
  if (!/^\d+$/.test(String(metadata.generation))) throw rebuildRequired();
  // Read the same immutable object generation whose size was checked.
  const [contents] = await bucket.file(file.name, { generation: metadata.generation }).download();
  if (contents.byteLength > 4096) throw rebuildRequired();
  return JSON.parse(contents.toString('utf8'));
}

async function readPublishedInviteManifest(project: InvitePublishedProject): Promise<unknown> {
  const [{ createStorage }, { getPublishedBucketName }] = await Promise.all([
    import('../../local/storage.js'), import('../../utils/runtimeStorageConfig.js'),
  ]);
  const bucket = createStorage().bucket(getPublishedBucketName());
  return readStoredManifest(bucket, `project-${project.publishedSubdomain}/${SUPABASE_BUILD_MANIFEST}`);
}

/** Invitees use the public published app, which can be older than the latest preview. */
export async function getSupabasePublishedInviteState(
  project: InvitePublishedProject,
  binding: PublishedBinding | null,
  readManifest: (project: InvitePublishedProject) => Promise<unknown> = readPublishedInviteManifest,
): Promise<boolean> {
  if (!binding || !project.publishedUrl || !project.publishedSubdomain ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(project.publishedSubdomain) ||
      (project.publishVisibility || 'public') !== 'public' ||
      project.publishedEnvironment !== process.env.BUMPAI_ENVIRONMENT) return false;
  try {
    const published = new URL(project.publishedUrl);
    if (published.origin !== project.publishedUrl.replace(/\/$/, '') ||
        (published.protocol !== 'https:' && !(isLocalMode() && published.protocol === 'http:'))) return false;
    const actual = await readManifest(project);
    const expected = supabaseBuildManifest({ projectRef: binding.projectRef, url: binding.projectUrl, publishableKey: binding.publishableKey });
    assertSupabaseManifest(actual, { ...expected, capabilities: { invite: 1 } });
    return true;
  } catch { return false; }
}

/** App installation is proven by the current saved preview, never its provider connection alone. */
export async function getSupabaseAppAuthState(
  project: PublishedProject,
  binding: PublishedBinding | null,
  readManifest: (project: PublishedProject) => Promise<unknown> = readPublishedManifest,
): Promise<SupabaseAppAuthState> {
  if (!project.hasSuccessfulBuild) return { status: 'not_installed' };
  let actual: unknown;
  try { actual = await readManifest(project); }
  catch { return { status: 'unknown' }; }
  if (actual === null) return { status: 'not_installed' };
  if (!validBuildManifest(actual)) return { status: 'unknown' };
  if (!binding) return { status: 'needs_rebuild' };
  let expected: SupabaseBuildManifest;
  try { expected = supabaseBuildManifest({ projectRef: binding.projectRef, url: binding.projectUrl, publishableKey: binding.publishableKey }); }
  catch { return { status: 'unknown' }; }
  try { assertSupabaseManifest(actual, expected); return { status: 'installed' }; }
  catch { return { status: 'needs_rebuild' }; }
}

/** Verify the actual stored preview artifact, not a mutable database success flag. */
export async function verifyPublishedSupabaseBinding(
  project: PublishedProject,
  binding: PublishedBinding,
  readManifest: (project: PublishedProject) => Promise<unknown> = readPublishedManifest,
): Promise<void> {
  try {
    const expected = supabaseBuildManifest({ projectRef: binding.projectRef, url: binding.projectUrl, publishableKey: binding.publishableKey });
    assertSupabaseManifest(await readManifest(project), expected);
  } catch {
    throw rebuildRequired();
  }
}
