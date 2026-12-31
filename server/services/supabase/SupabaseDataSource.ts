import { createHash } from 'node:crypto';
import type { SupabaseDataColumn, SupabaseDataSchema, SupabaseDataTable } from '../../../src/types/supabase-data.js';
import { publicAuthConfig, renderSupabaseAuthFiles, SUPABASE_AUTH_SDK_VERSION, SUPABASE_AUTH_SOURCE_MARKER, SUPABASE_AUTH_SOURCE_ROOT, type AuthSetupRunner, type PublicSupabaseAuthConfig } from './auth-template/index.js';
import { SupabaseError } from './policy.js';

export const SUPABASE_DATA_REQUIREMENTS = `${SUPABASE_AUTH_SOURCE_ROOT}/data-schema.json`;
export const SUPABASE_DATA_SOURCE_MARKER = 'Bump Supabase Data integration v1.';
// Auth setup replaces config.ts and removes this marker when real auth is installed.
export const SUPABASE_DATA_ONLY_CONFIG_MARKER = '// Bump Supabase Data-only client: authentication UI is not installed.';
export const SUPABASE_DATA_MANIFEST_MAX_BYTES = 524_288;

export interface SupabaseDataGenerationContext {
  projectId: string;
  config: PublicSupabaseAuthConfig;
  schema: SupabaseDataSchema;
  canManage: boolean;
}

/** Explicit projection keeps future provider response fields out of model context. */
export function publicSupabaseDataSchema(schema: SupabaseDataSchema): SupabaseDataSchema {
  return { tables: schema.tables.map(table => ({ name: table.name, physicalName: table.physicalName, schema: table.schema,
    accessMode: table.accessMode, policyStatus: table.policyStatus,
    columns: table.columns.map(column => ({ name: column.name, type: column.type, nullable: column.nullable,
      primaryKey: column.primaryKey, generated: column.generated, hasDefault: column.hasDefault })),
  })) };
}

export interface SupabaseDataManifest {
  version: 1;
  projectId: string;
  projectRef: string;
  url: string;
  keyFingerprint: string;
  bindingFingerprint: string;
  authRequired: boolean;
  tables: SupabaseDataTable[];
}

export const dataRebuildRequired = () => new SupabaseError('This app’s database requirements no longer match its connected Supabase project. Inspect the Data tab, run setup_supabase_data and rebuild before publishing. Restoring source does not restore or remove database data.', 'SUPABASE_DATA_REBUILD_REQUIRED', 409);
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const exact = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const name = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_]{0,31}$/.test(value) && !value.startsWith('pg_') && !value.startsWith('bump_');
const columnTypes = ['text', 'number', 'boolean', 'uuid', 'timestamp', 'json'];

/** Validate and project metadata before it is embedded in executable source or a public artifact. */
export function normalizeDataTables(value: unknown, projectId: string): SupabaseDataTable[] {
  if (!/^[a-f0-9]{24}$/.test(projectId) || !Array.isArray(value) || value.length > 50) throw dataRebuildRequired();
  const seen = new Set<string>();
  const result = value.map(table => {
    if (!record(table) || !exact(table, ['name', 'physicalName', 'schema', 'accessMode', 'columns', 'policyStatus']) ||
        !name(table.name) || seen.has(table.name) || table.physicalName !== `bump_${projectId}_${table.name}` ||
        table.schema !== 'public' || !['private', 'public_read'].includes(String(table.accessMode)) || table.policyStatus !== 'verified' ||
        !Array.isArray(table.columns) || table.columns.length < 3 || table.columns.length > 35) throw dataRebuildRequired();
    seen.add(table.name);
    const columnNames = new Set<string>();
    const columns: SupabaseDataColumn[] = table.columns.map(column => {
      if (!record(column) || !exact(column, ['name', 'type', 'nullable', 'primaryKey', 'generated', 'hasDefault']) ||
          !name(column.name) || columnNames.has(column.name) || !columnTypes.includes(String(column.type)) ||
          ['nullable', 'primaryKey', 'generated', 'hasDefault'].some(key => typeof column[key] !== 'boolean')) throw dataRebuildRequired();
      columnNames.add(column.name);
      return { name: column.name, type: column.type as SupabaseDataColumn['type'], nullable: column.nullable as boolean,
        primaryKey: column.primaryKey as boolean, generated: column.generated as boolean, hasDefault: column.hasDefault as boolean };
    });
    const expected = [
      { name: 'id', type: 'uuid', nullable: false, primaryKey: true, generated: true, hasDefault: true },
      { name: 'created_at', type: 'timestamp', nullable: false, primaryKey: false, generated: true, hasDefault: true },
      { name: 'user_id', type: 'uuid', nullable: table.accessMode === 'public_read', primaryKey: false, generated: false, hasDefault: true },
    ];
    for (const reserved of expected) if (JSON.stringify(columns.find(column => column.name === reserved.name)) !== JSON.stringify(reserved)) throw dataRebuildRequired();
    if (columns.some(column => !['id', 'created_at', 'user_id'].includes(column.name) && (column.primaryKey || column.generated))) throw dataRebuildRequired();
    return { name: table.name, physicalName: table.physicalName as string, schema: 'public' as const,
      accessMode: table.accessMode as SupabaseDataTable['accessMode'], columns: columns.sort((a, b) => a.name.localeCompare(b.name)), policyStatus: 'verified' as const };
  });
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

export function dataBinding(config: PublicSupabaseAuthConfig) {
  const safe = publicAuthConfig(config, 'data');
  const binding = { projectRef: safe.projectRef, url: safe.url, publishableKey: safe.publishableKey };
  return { projectRef: safe.projectRef, url: safe.url, keyFingerprint: sha256(safe.publishableKey), bindingFingerprint: sha256(JSON.stringify(binding)) };
}

export function createSupabaseDataManifest(context: SupabaseDataGenerationContext, tables = context.schema.tables, authRequired = true): SupabaseDataManifest {
  return { version: 1, projectId: context.projectId, ...dataBinding(context.config), authRequired, tables: normalizeDataTables(tables, context.projectId) };
}

export function parseSupabaseDataManifest(value: unknown): SupabaseDataManifest {
  if (!record(value) || !exact(value, ['version', 'projectId', 'projectRef', 'url', 'keyFingerprint', 'bindingFingerprint', 'authRequired', 'tables']) || value.version !== 1 || typeof value.authRequired !== 'boolean' ||
      typeof value.projectId !== 'string' || typeof value.projectRef !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(value.projectRef) ||
      typeof value.url !== 'string' || typeof value.keyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(value.keyFingerprint) ||
      typeof value.bindingFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(value.bindingFingerprint)) throw dataRebuildRequired();
  try { const url = new URL(value.url); if (!['http:', 'https:'].includes(url.protocol) || url.origin !== value.url) throw dataRebuildRequired(); }
  catch { throw dataRebuildRequired(); }
  return { version: 1, projectId: value.projectId, projectRef: value.projectRef, url: value.url, keyFingerprint: value.keyFingerprint,
    bindingFingerprint: value.bindingFingerprint, authRequired: value.authRequired, tables: normalizeDataTables(value.tables, value.projectId) };
}

export function assertSupabaseDataRequirements(required: SupabaseDataManifest, current: SupabaseDataGenerationContext): void {
  const live = createSupabaseDataManifest(current, current.schema.tables.filter(table => required.tables.some(item => item.name === table.name)));
  if (required.projectId !== live.projectId || Object.entries(dataBinding(current.config)).some(([key, value]) => required[key as keyof SupabaseDataManifest] !== value)) throw dataRebuildRequired();
  for (const table of required.tables) {
    const actual = live.tables.find(item => item.name === table.name);
    if (!actual || actual.physicalName !== table.physicalName || actual.accessMode !== table.accessMode || actual.policyStatus !== 'verified') throw dataRebuildRequired();
    for (const column of table.columns) {
      if (JSON.stringify(actual.columns.find(item => item.name === column.name)) !== JSON.stringify(column)) throw dataRebuildRequired();
    }
    // New nullable/defaulted columns are compatible with a restored older source snapshot.
    if (actual.columns.some(column => !table.columns.some(item => item.name === column.name) && !column.nullable && !column.hasDefault)) throw dataRebuildRequired();
  }
}

export interface SupabaseDataSourceReader {
  readFile(projectId: string, path: string): Promise<string>;
  listFiles(projectId: string, path: string, recursive: boolean): Promise<string[]>;
}

export async function readSupabaseDataRequirements(aiProjectId: string, runner: SupabaseDataSourceReader): Promise<SupabaseDataManifest | null> {
  const files = await runner.listFiles(aiProjectId, 'src', true);
  const found = files.some(file => file.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/app\//, '') === SUPABASE_DATA_REQUIREMENTS);
  if (!found) return null;
  const raw = await runner.readFile(aiProjectId, SUPABASE_DATA_REQUIREMENTS);
  if (Buffer.byteLength(raw) > SUPABASE_DATA_MANIFEST_MAX_BYTES) throw dataRebuildRequired();
  try { return parseSupabaseDataManifest(JSON.parse(raw)); } catch { throw dataRebuildRequired(); }
}

function columnType(column: SupabaseDataColumn): string {
  const type = column.type === 'number' ? 'number' : column.type === 'boolean' ? 'boolean' : column.type === 'json' ? 'Json' : 'string';
  return type + (column.nullable ? ' | null' : '');
}

/** A typed view over the existing singleton, not a second client or proxy. */
export function renderSupabaseDataTypes(manifest: SupabaseDataManifest): string {
  const shapes = (kind: 'Row' | 'Insert' | 'Update') => manifest.tables.map(table => {
    const fields = table.columns.filter(column => kind === 'Row' || (!column.generated && (kind !== 'Update' || column.name !== 'user_id')))
      .map(column => `    ${JSON.stringify(column.name)}${kind === 'Update' || (kind === 'Insert' && (column.nullable || column.hasDefault)) ? '?' : ''}: ${columnType(column)};`).join('\n');
    return `  ${JSON.stringify(table.name)}: {\n${fields}\n  };`;
  }).join('\n');
  return `// ${SUPABASE_DATA_SOURCE_MARKER} Regenerate with setup_supabase_data; keep client.ts unchanged.\nimport type { SupabaseClient } from '@supabase/supabase-js';\nimport { supabase } from './client';\n\nexport type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];\nexport interface DataRows {\n${shapes('Row')}\n}\nexport interface DataInserts {\n${shapes('Insert')}\n}\nexport interface DataUpdates {\n${shapes('Update')}\n}\nexport interface Database {\n  public: {\n    Tables: {\n${manifest.tables.map(table => `      ${JSON.stringify(table.physicalName)}: { Row: DataRows[${JSON.stringify(table.name)}]; Insert: DataInserts[${JSON.stringify(table.name)}]; Update: DataUpdates[${JSON.stringify(table.name)}]; Relationships: [] };`).join('\n')}\n    };\n    Views: { [_ in never]: never };\n    Functions: { [_ in never]: never };\n    Enums: { [_ in never]: never };\n    CompositeTypes: { [_ in never]: never };\n  };\n}\nexport const tables = ${JSON.stringify(Object.fromEntries(manifest.tables.map(table => [table.name, table.physicalName])), null, 2)} as const;\nexport const database = supabase as SupabaseClient<Database>;\n`;
}

export async function materializeSupabaseData(aiProjectId: string, context: SupabaseDataGenerationContext, selectedNames: string[], runner: AuthSetupRunner, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const previous = await readSupabaseDataRequirements(aiProjectId, runner);
  const requiredNames = new Set([...(previous?.tables.map(table => table.name) || []), ...selectedNames]);
  const selected = context.schema.tables.filter(table => requiredNames.has(table.name));
  if (selected.length !== requiredNames.size) throw dataRebuildRequired();
  const templates = await renderSupabaseAuthFiles(context.config, aiProjectId);
  const files = new Set((await runner.listFiles(aiProjectId, 'src', true)).map(file => file.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/app\//, '')));
  const clientPath = `${SUPABASE_AUTH_SOURCE_ROOT}/client.ts`;
  const configPath = `${SUPABASE_AUTH_SOURCE_ROOT}/config.ts`;
  const typesPath = `${SUPABASE_AUTH_SOURCE_ROOT}/database.ts`;
  const readmePath = `${SUPABASE_AUTH_SOURCE_ROOT}/DATA.md`;
  const existing = new Map<string, string>();
  for (const name of [clientPath, configPath, typesPath, readmePath]) {
    if (!files.has(name)) continue;
    const source = await runner.readFile(aiProjectId, name);
    const marker = [clientPath, configPath].includes(name) ? `// ${SUPABASE_AUTH_SOURCE_MARKER}` : name === readmePath ? `<!-- ${SUPABASE_DATA_SOURCE_MARKER} -->` : `// ${SUPABASE_DATA_SOURCE_MARKER}`;
    if (!source.startsWith(marker)) throw new SupabaseError(`An existing integration owns ${name}. Inspect it before installing data support; no source was overwritten.`, 'SUPABASE_DATA_SOURCE_CONFLICT', 409);
    existing.set(name, source);
  }
  const packageJson = JSON.parse(await runner.readFile(aiProjectId, 'package.json'));
  const sdk = packageJson.dependencies?.['@supabase/supabase-js'] ?? packageJson.devDependencies?.['@supabase/supabase-js'];
  if (sdk && (typeof sdk !== 'string' || !/^[~^]?2\./.test(sdk))) throw new SupabaseError('Inspect the existing Supabase SDK version before adding data support.', 'SUPABASE_DATA_SOURCE_CONFLICT', 409);
  signal?.throwIfAborted();
  if (!sdk) {
    await runner.stopVite(aiProjectId);
    try {
      if (!(await runner.exec(aiProjectId, `npm install --save-exact --ignore-scripts @supabase/supabase-js@${SUPABASE_AUTH_SDK_VERSION}`)).success) throw new Error('Supabase SDK installation failed. Source is unchanged; provisioned database tables remain available in Data.');
    } finally { await runner.startVite(aiProjectId); }
  }
  const dataOnly = !existing.has(configPath) || existing.get(configPath)!.includes(SUPABASE_DATA_ONLY_CONFIG_MARKER);
  const manifest = createSupabaseDataManifest(context, selected, !dataOnly);
  const configSource = templates[configPath].replace('\n', dataOnly ? `\n${SUPABASE_DATA_ONLY_CONFIG_MARKER}\n` : '\n');
  const written: Record<string, string> = {
    [configPath]: configSource,
    ...(!existing.has(clientPath) ? { [clientPath]: templates[clientPath] } : {}),
    [typesPath]: renderSupabaseDataTypes(manifest),
    [readmePath]: `<!-- ${SUPABASE_DATA_SOURCE_MARKER} -->\n# App database\n\nImport { database, tables } from './database' and use database.from(tables.table_name). The exported client is the existing Supabase singleton, with database types. Keep client.ts unchanged. Check every Supabase error; show loading, empty and failure states. Do not use localStorage or seeded arrays as a persistence fallback.\n\nPrivate tables allow signed-in app users to read and change only their own rows. public_read tables also allow everyone to read; writes still require a signed-in owner. id and created_at are generated, user_id defaults to auth.uid() and cannot be changed by app users. Use the Supabase dashboard for direct record management. Do not expose administrator credentials in the app.\n\nUse setup_supabase_auth for workflows that need accounts or writes. The connected Supabase project issues the sessions these policies recognize. Additive database changes must use setup_supabase_data; never invent table names or execute raw SQL from browser source.\n\nThe public config, typed client and data-schema.json travel with source exports and checkpoints. Exported apps connect directly to this Supabase project and do not require a Bump data proxy. Restoring source changes no database tables or rows. Rebuild checks its required schema against the live database; compatible nullable-column additions are allowed. Database backup, deletion or migration is a separate provider operation.\n`,
    [SUPABASE_DATA_REQUIREMENTS]: `${JSON.stringify(manifest, null, 2)}\n`,
  };
  for (const [name, source] of Object.entries(written)) { signal?.throwIfAborted(); await runner.writeFile(aiProjectId, name, source); }
  return { created: Object.keys(written), preserved: existing.has(clientPath) ? [clientPath] : [], dataOnly, manifest };
}
