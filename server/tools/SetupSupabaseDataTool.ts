import path from 'node:path';
import type { SupabaseDataTableInput } from '../../src/types/supabase-data.js';
import { parseDataTableInput } from '../services/supabase/SupabaseDatabase.js';
import { materializeSupabaseData, type SupabaseDataGenerationContext } from '../services/supabase/SupabaseDataSource.js';
import type { AuthSetupRunner } from '../services/supabase/auth-template/index.js';
import { SupabaseError } from '../services/supabase/policy.js';
import { loadSupabaseDataContext, requireSupabaseDataActor, type SupabaseDataContextLoader } from './GetSupabaseSchemaTool.js';

type PrepareTables = (aiProjectId: string, userId: string, tables: SupabaseDataTableInput[]) => Promise<SupabaseDataGenerationContext & {
  changes?: Array<{ table: string; action: 'create' | 'add_columns'; columns: string[] }>;
}>;
const prepareTables: PrepareTables = async (aiProjectId, userId, tables) => {
  const { prepareSupabaseDataTables } = await import('../services/supabase/ProjectSupabaseDataService.js');
  return prepareSupabaseDataTables(aiProjectId, userId, tables);
};

export function parseSupabaseDataSetup(value: unknown): SupabaseDataTableInput[] {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => key !== 'tables') ||
      !Array.isArray((value as { tables?: unknown }).tables) || (value as { tables: unknown[] }).tables.length > 8) {
    throw new SupabaseError('Provide a tables array containing supported table definitions. No SQL, credentials or project override is accepted.', 'SUPABASE_INVALID_DATA', 400);
  }
  const tables = (value as { tables: unknown[] }).tables.map(parseDataTableInput);
  if (new Set(tables.map(table => table.name)).size !== tables.length) throw new SupabaseError('Table names must be unique.', 'SUPABASE_INVALID_DATA', 400);
  return tables;
}

export class SetupSupabaseDataTool {
  name = 'setup_supabase_data';
  description = 'Add requested real Supabase tables with verified row-level ownership policies, then materialize the shared client, table mappings, types and portable schema requirements. Additive/idempotent only. Empty tables installs source for existing verified tables without changing the database. Never accepts SQL, credentials, rows or provider project overrides.';
  private readonly projectId: string;
  constructor(workingDir: string, private readonly userId?: string, private readonly dependencies?: { loadContext: SupabaseDataContextLoader; prepareTables: PrepareTables; runner: AuthSetupRunner }) {
    this.projectId = path.basename(workingDir).replace(/^project-/, '');
  }
  toGeminiFunction() {
    return { name: this.name, description: this.description, parameters: { type: 'object', required: ['tables'], properties: {
      tables: { type: 'array', description: 'Up to eight requested table definitions, or [] to use existing verified tables. Bump adds id, created_at and user_id. Repeated setup must preserve access mode and existing columns; only new nullable columns may be added.', items: {
        type: 'object', required: ['name', 'accessMode', 'columns'], properties: {
          name: { type: 'string', description: '1–32 lowercase letters, digits or underscores; starts with a letter. Do not prefix with bump_ or pg_.' },
          accessMode: { type: 'string', enum: ['private', 'public_read'], description: 'private: signed-in users access their own rows. public_read: everyone can also read; writes still require a signed-in row owner.' },
          columns: { type: 'array', items: { type: 'object', required: ['name', 'type', 'nullable'], properties: {
            name: { type: 'string' }, type: { type: 'string', enum: ['text', 'number', 'boolean', 'uuid', 'timestamp', 'json'] }, nullable: { type: 'boolean' },
          } } },
        },
      } },
    } } };
  }
  async execute(params: unknown, options?: { abortSignal?: AbortSignal }) {
    const tables = parseSupabaseDataSetup(params);
    const actor = requireSupabaseDataActor(this.userId);
    options?.abortSignal?.throwIfAborted();
    const dependencies = this.dependencies || { loadContext: loadSupabaseDataContext, prepareTables, runner: (await import('../services/RemoteExecutionService.js')).RemoteExecutionService };
    const prepared = tables.length ? await dependencies.prepareTables(this.projectId, actor, tables) : undefined;
    const context = prepared ?? await dependencies.loadContext(this.projectId, actor);
    options?.abortSignal?.throwIfAborted();
    const selected = tables.length ? tables.map(table => table.name) : context.schema.tables.filter(table => table.policyStatus === 'verified').map(table => table.name);
    const result = await materializeSupabaseData(this.projectId, context, selected, dependencies.runner, options?.abortSignal);
    return { success: true, projectRef: context.config.projectRef, schema: { tables: result.manifest.tables }, created: result.created, preserved: result.preserved, dataOnly: result.dataOnly, changes: prepared?.changes ?? [],
      instructions: [
        'Read src/integrations/supabase/DATA.md and database.ts. Import { database, tables } from the generated database module; database is the existing Supabase singleton with typed rows. Leave client.ts unchanged, including when Auth is installed.',
        'Replace temporary/mock persistence with real database.from(tables.logical_name) queries. Check returned errors and show loading, empty, success and failure states. Do not claim an operation succeeded or fall back to localStorage when a query fails.',
        'Private tables allow only signed-in app users to access their own rows. public_read adds public SELECT but never anonymous writes. Omit generated id/created_at on inserts; user_id defaults to auth.uid() and is immutable to app users. Never add service-role credentials or bypass RLS.',
        'Use setup_supabase_auth for sign-in when the requested data workflow requires authenticated access. Follow its instructions to wire real Supabase sessions. These policies authorize Supabase users. Call it before wiring flows that insert or modify records.',
        'data-schema.json is a checked requirement snapshot, not a database rollback. Keep it in source exports. Restoring a source checkpoint never deletes tables or rows. Build and publish recheck the required schema and policies against the current connected project.',
        'Finish with build_project after wiring real queries into the existing app design. Provisioning source alone does not prove the UI works. Storage, file uploads, server functions and arbitrary SQL migrations are not configured by this tool.',
      ] };
  }
}
