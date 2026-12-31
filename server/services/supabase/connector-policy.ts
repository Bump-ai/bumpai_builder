import { claimProjectDatabaseProvider, projectDatabaseProvider, workspaceSupabaseEnabled } from '../project-database-provider.js';
import { SupabaseError } from './policy.js';
import { SUPABASE_NATIVE_DATABASE_REASON } from '../../../src/lib/supabase-project-policy.js';

export const SUPABASE_DISABLED_MESSAGE = 'Supabase is disabled for this workspace. Ask an owner or admin to enable it in Connectors → Supabase, then send your request again.';
export const NATIVE_DATABASE_MESSAGE = `${SUPABASE_NATIVE_DATABASE_REASON} To use Supabase, choose it before setting up a database in a new project.`;

export async function requireSupabaseWorkspace(workspaceId: string) {
  if (!await workspaceSupabaseEnabled(workspaceId)) {
    throw new SupabaseError(SUPABASE_DISABLED_MESSAGE, 'SUPABASE_DISABLED', 409);
  }
}

export async function requireNoNativeDatabase(projectId: string) {
  if (await projectDatabaseProvider(projectId) === 'bump') {
    throw new SupabaseError(NATIVE_DATABASE_MESSAGE, 'SUPABASE_NATIVE_DATABASE', 409);
  }
}

export async function requireSupabaseProjectChoice(workspaceId: string, projectId: string, claim = false) {
  if (!claim) await requireNoNativeDatabase(projectId);
  await requireSupabaseWorkspace(workspaceId);
  if (claim && !await claimProjectDatabaseProvider(projectId, 'supabase')) {
    throw new SupabaseError(NATIVE_DATABASE_MESSAGE, 'SUPABASE_NATIVE_DATABASE', 409);
  }
}
