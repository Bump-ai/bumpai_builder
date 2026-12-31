import type { SupabaseDataSchema, SupabaseDataTableInput } from '../../../src/types/supabase-data.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { ProjectSupabaseBinding } from '../../models/ProjectSupabaseBinding.mongoose.js';
import { checkProjectAccess } from '../../utils/workspaceUtils.js';
import { isLocalMode } from '../../local/config.js';
import { supabaseContext, type GenerationSupabaseConfig } from './ProjectSupabaseService.js';
import { supabaseBroker } from './SupabaseBrokerClient.js';
import { isPublicSupabaseKey, SupabaseError } from './policy.js';
import { parseDataTableInput } from './SupabaseDatabase.js';
import { parseSupabaseExampleImport, type SupabaseExampleImportCapability, type SupabaseExampleImportResult } from './SupabaseExampleImport.js';
import { requireNoNativeDatabase, requireSupabaseProjectChoice } from './connector-policy.js';

export interface SupabaseDataContext {
  projectId: string;
  config: GenerationSupabaseConfig;
  schema: SupabaseDataSchema;
  canManage: boolean;
}

async function contextFor(aiProjectId: string, userId: string, manage: boolean) {
  if (!userId || typeof userId !== 'string' || !/^[a-f0-9]{24}$/.test(aiProjectId)) {
    throw new SupabaseError('An authenticated project session is required to use app data.', 'SUPABASE_FORBIDDEN', 403);
  }
  const project = await ProjectMetadata.findOne({ aiProjectId, status: { $ne: 'deleted' } });
  const access = await checkProjectAccess(project, userId);
  const canManage = access.hasAccess && ['owner', 'admin'].includes(access.role);
  if (!project || !access.hasAccess || (manage && !canManage)) {
    throw new SupabaseError('Only project owners and workspace admins can create or change app tables.', 'SUPABASE_FORBIDDEN', 403);
  }
  if (manage) await requireSupabaseProjectChoice(String(project.workspaceId), String(project._id));
  else await requireNoNativeDatabase(String(project._id));
  const binding = await ProjectSupabaseBinding.findOne({ projectId: project._id, workspaceId: project.workspaceId }).select('+publishableKey');
  if (!binding || (binding.local && !isLocalMode())) throw new SupabaseError('Connect Supabase in the Data tab before adding persistent data.', 'SUPABASE_NOT_CONNECTED', 409);
  if (!isPublicSupabaseKey(binding.publishableKey)) throw new SupabaseError('Reconnect Supabase to restore this app’s public connection.', 'SUPABASE_REAUTHORIZE', 409);
  return {
    request: { ...supabaseContext(project, userId), projectRef: binding.projectRef },
    projectId: String(project._id), canManage,
    config: { projectRef: binding.projectRef, url: binding.projectUrl, publishableKey: binding.publishableKey } as GenerationSupabaseConfig,
  };
}

/** Generation receives schema metadata, never customer records or privileged keys. */
export async function getSupabaseDataContext(aiProjectId: string, userId: string): Promise<SupabaseDataContext> {
  const { request, ...context } = await contextFor(aiProjectId, userId, false);
  return { ...context, schema: await supabaseBroker<SupabaseDataSchema>('data-schema', request) };
}

/** No public arbitrary-row endpoint: the request capability comes from the trusted tool instance. */
export async function importSupabaseExamples(aiProjectId: string, userId: string, capability: SupabaseExampleImportCapability, input: unknown): Promise<SupabaseExampleImportResult> {
  const examples = parseSupabaseExampleImport(input);
  const { request } = await contextFor(aiProjectId, userId, true);
  return supabaseBroker<SupabaseExampleImportResult>('data-import-examples', { ...request, capability, examples });
}

/** Additive operations can be retried after a partial provider failure. */
export async function prepareSupabaseDataTables(aiProjectId: string, userId: string, tables: SupabaseDataTableInput[]) {
  if (!Array.isArray(tables) || tables.length < 1 || tables.length > 8) {
    throw new SupabaseError('Prepare between one and eight app tables at a time.', 'SUPABASE_INVALID_DATA', 400);
  }
  const definitions = tables.map(parseDataTableInput);
  if (new Set(definitions.map(table => table.name)).size !== definitions.length) {
    throw new SupabaseError('Each table must have a different name.', 'SUPABASE_INVALID_DATA', 400);
  }
  const { request, ...context } = await contextFor(aiProjectId, userId, true);
  let schema = await supabaseBroker<SupabaseDataSchema>('data-schema', request);
  const changes: Array<{ table: string; action: 'create' | 'add_columns'; columns: string[] }> = [];
  // Validate all existing-table changes before the first mutation.
  for (const definition of definitions) {
    const existing = schema.tables.find(table => table.name === definition.name);
    if (!existing) continue;
    if (existing.policyStatus !== 'verified' || existing.accessMode !== definition.accessMode) {
      throw new SupabaseError(`The access rules for ${definition.name} do not match this request. Review the table in Data.`, 'SUPABASE_DATA_CONFLICT', 409);
    }
    for (const column of definition.columns) {
      const current = existing.columns.find(item => item.name === column.name);
      if ((current && (current.type !== column.type || current.nullable !== column.nullable)) || (!current && !column.nullable)) {
        throw new SupabaseError(`Only compatible, nullable columns can be added to ${definition.name}. Existing data and types are preserved.`, 'SUPABASE_DATA_CONFLICT', 409);
      }
    }
  }
  for (const definition of definitions) {
    const existing = schema.tables.find(table => table.name === definition.name);
    if (!existing) {
      await supabaseBroker('data-create-table', { ...request, definition });
      changes.push({ table: definition.name, action: 'create', columns: definition.columns.map(column => column.name) });
    }
    else {
      const columns = definition.columns.filter(column => !existing.columns.some(item => item.name === column.name));
      if (columns.length) {
        await supabaseBroker('data-add-columns', { ...request, table: definition.name, columns });
        changes.push({ table: definition.name, action: 'add_columns', columns: columns.map(column => column.name) });
      }
    }
  }
  schema = await supabaseBroker<SupabaseDataSchema>('data-schema', request);
  return { ...context, schema, changes };
}
