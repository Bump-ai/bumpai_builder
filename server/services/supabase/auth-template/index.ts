import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

export const SUPABASE_AUTH_SDK_VERSION = '2.116.0';
export const SUPABASE_AUTH_SOURCE_MARKER = 'Bump Supabase Auth integration v1.';
export const SUPABASE_AUTH_SOURCE_ROOT = 'src/integrations/supabase';
const PRE_INVITATION_CLIENT_DIGEST = '04aeab3154b272e834ff9361a2a9222f9a4881845061d396451a82d9467a4dcb';

/** Customized clients are preserved and cannot claim the maintained invite capability. */
export async function isInviteCapableAuthClient(source: string): Promise<boolean> {
  return source === await readFile(new URL('client.ts.txt', import.meta.url), 'utf8');
}

export interface PublicSupabaseAuthConfig {
  projectRef: string;
  url: string;
  publishableKey: string;
}

/** An explicit projection prevents future private binding fields entering source. */
export function publicAuthConfig(config: PublicSupabaseAuthConfig, aiProjectId: string) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(config.projectRef) || !/^[a-zA-Z0-9_-]{1,80}$/.test(aiProjectId)) {
    throw new Error('The connected Supabase project reference is invalid.');
  }
  const url = new URL(config.url);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('The connected Supabase URL must be an HTTP origin.');
  }
  const key = config.publishableKey;
  if (typeof key !== 'string' || key.length > 8192) throw new Error('A public Supabase key is required.');
  let isPublic = /^sb_publishable_[a-zA-Z0-9_-]+$/.test(key);
  if (!isPublic && key.split('.').length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8'));
      isPublic = payload.role === 'anon';
    } catch { /* Invalid JWT is rejected below. */ }
  }
  if (!isPublic) throw new Error('Only a Supabase publishable or legacy anon key may be used in browser source.');
  return {
    version: 1,
    projectRef: config.projectRef,
    url: url.origin,
    publishableKey: key,
    storageKey: `bump-${aiProjectId}-${config.projectRef}-auth`,
  };
}

export async function renderSupabaseAuthFiles(config: PublicSupabaseAuthConfig, aiProjectId: string): Promise<Record<string, string>> {
  const publicConfig = publicAuthConfig(config, aiProjectId);
  const names = ['client.ts', 'AuthProvider.tsx', 'ProtectedRoute.tsx', 'AuthPage.tsx', 'README.md'];
  const files: Record<string, string> = {
    [`${SUPABASE_AUTH_SOURCE_ROOT}/config.ts`]: `// ${SUPABASE_AUTH_SOURCE_MARKER} This configuration is intentionally public.\nexport const supabaseConfig = ${JSON.stringify(publicConfig, null, 2)} as const;\n`,
  };
  for (const name of names) {
    files[`${SUPABASE_AUTH_SOURCE_ROOT}/${name}`] = await readFile(new URL(`${name}.txt`, import.meta.url), 'utf8');
  }
  return files;
}

export interface AuthSetupRunner {
  readFile: (projectId: string, path: string) => Promise<string>;
  listFiles: (projectId: string, path: string, recursive: boolean) => Promise<string[]>;
  writeFile: (projectId: string, path: string, content: string) => Promise<void>;
  stopVite: (projectId: string) => Promise<unknown>;
  startVite: (projectId: string) => Promise<unknown>;
  exec: (projectId: string, command: string) => Promise<{ success: boolean }>;
}

export interface SupabaseAuthSetupOptions {
  restoreMaintainedClient?: boolean;
}

export function parseSupabaseAuthSetupOptions(value: unknown = {}): SupabaseAuthSetupOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.entries(value).some(([key, setting]) => key !== 'restoreMaintainedClient' || typeof setting !== 'boolean')) {
    throw new Error('Authentication setup accepts only the optional restoreMaintainedClient boolean.');
  }
  return { restoreMaintainedClient: (value as SupabaseAuthSetupOptions).restoreMaintainedClient === true };
}

export async function materializeSupabaseAuth(
  aiProjectId: string,
  config: PublicSupabaseAuthConfig,
  runner: AuthSetupRunner,
  signal?: AbortSignal,
  options: SupabaseAuthSetupOptions = {},
): Promise<{ created: string[]; preserved: string[]; sdk: string; restoredClient: boolean; clientBackupPath?: string; inviteRuntimeReady: boolean }> {
  const setup = parseSupabaseAuthSetupOptions(options);
  signal?.throwIfAborted();
  const files = await renderSupabaseAuthFiles(config, aiProjectId);
  const manifest = JSON.parse(await runner.readFile(aiProjectId, 'package.json'));
  const existingSdk = manifest.dependencies?.['@supabase/supabase-js'] ?? manifest.devDependencies?.['@supabase/supabase-js'];
  if (existingSdk && (typeof existingSdk !== 'string' || !/^[~^]?2\./.test(existingSdk))) {
    throw new Error('This app already declares an unsupported Supabase SDK version. Inspect its existing integration before upgrading it.');
  }
  const paths = new Set((await runner.listFiles(aiProjectId, 'src', true)).map((file) => file.replace(/^\.\//, '').replace(/^\/app\//, '')));
  const preserved: string[] = [];
  const clientPath = `${SUPABASE_AUTH_SOURCE_ROOT}/client.ts`;
  let backup: { path: string; source: string } | undefined;
  for (const filePath of Object.keys(files)) {
    if (!paths.has(filePath)) continue;
    const existing = await runner.readFile(aiProjectId, filePath);
    // README is not executable and can have user documentation; preserve it.
    if (!filePath.endsWith('/README.md') && !existing.startsWith(`// ${SUPABASE_AUTH_SOURCE_MARKER}`)) {
      throw new Error(`An existing integration owns ${filePath}. Inspect and adapt it before installing Bump auth; no files were overwritten.`);
    }
    const stockClientUpgrade = filePath.endsWith('/client.ts') && createHash('sha256').update(existing).digest('hex') === PRE_INVITATION_CLIENT_DIGEST;
    const restoreClient = filePath === clientPath && setup.restoreMaintainedClient === true && existing !== files[filePath];
    if (restoreClient) {
      backup = { path: `.bump/auth-backups/client-${createHash('sha256').update(existing).digest('hex')}.txt`, source: existing };
    }
    if (!filePath.endsWith('/config.ts') && !stockClientUpgrade && !restoreClient) preserved.push(filePath);
  }
  signal?.throwIfAborted();
  if (!existingSdk) {
    await runner.stopVite(aiProjectId);
    try {
      const installed = await runner.exec(aiProjectId, `npm install --save-exact --ignore-scripts @supabase/supabase-js@${SUPABASE_AUTH_SDK_VERSION}`);
      if (!installed.success) throw new Error('Supabase SDK installation failed. The previous app source is unchanged; retry setup after resolving the package installation.');
    } finally {
      await runner.startVite(aiProjectId);
    }
  }
  if (backup) {
    signal?.throwIfAborted();
    // Save custom logic before the explicit replacement. A failed backup write
    // aborts setup before the maintained client or any UI file is overwritten.
    await runner.writeFile(aiProjectId, backup.path, backup.source);
  }
  const created: string[] = [];
  for (const [filePath, content] of Object.entries(files)) {
    signal?.throwIfAborted();
    if (preserved.includes(filePath)) continue;
    await runner.writeFile(aiProjectId, filePath, content);
    created.push(filePath);
  }
  // Authentication installation upgrades an existing Data-only source contract.
  // This changes source metadata only; it never replays a database migration.
  const data = await import('../SupabaseDataSource.js');
  const requirements = await data.readSupabaseDataRequirements(aiProjectId, runner);
  if (requirements && !requirements.authRequired) {
    signal?.throwIfAborted();
    await runner.writeFile(aiProjectId, data.SUPABASE_DATA_REQUIREMENTS, `${JSON.stringify({ ...requirements, authRequired: true }, null, 2)}\n`);
    created.push(data.SUPABASE_DATA_REQUIREMENTS);
  }
  return {
    created, preserved, sdk: existingSdk || SUPABASE_AUTH_SDK_VERSION,
    restoredClient: Boolean(backup), ...(backup ? { clientBackupPath: backup.path } : {}),
    inviteRuntimeReady: await isInviteCapableAuthClient(await runner.readFile(aiProjectId, clientPath)),
  };
}
