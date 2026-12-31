import path from 'node:path';
import { publicSupabaseDataSchema, type SupabaseDataGenerationContext } from '../services/supabase/SupabaseDataSource.js';
import { SupabaseError } from '../services/supabase/policy.js';

export type SupabaseDataContextLoader = (aiProjectId: string, userId: string) => Promise<SupabaseDataGenerationContext>;
export const loadSupabaseDataContext: SupabaseDataContextLoader = async (aiProjectId, userId) => {
  const { getSupabaseDataContext } = await import('../services/supabase/ProjectSupabaseDataService.js');
  return getSupabaseDataContext(aiProjectId, userId);
};

export function requireSupabaseDataActor(userId?: string): string {
  if (typeof userId !== 'string' || !userId.trim()) throw new SupabaseError('A signed-in Bump user is required to inspect or change the app database.', 'SUPABASE_PERMISSION_REQUIRED', 403);
  return userId;
}

export class GetSupabaseSchemaTool {
  name = 'get_supabase_schema';
  description = 'Inspect the connected app database’s actual managed tables, columns and verified access policies. Returns schema only, never customer rows or privileged credentials. No project override or SQL accepted.';
  private readonly projectId: string;
  constructor(workingDir: string, private readonly userId?: string, private readonly loadContext: SupabaseDataContextLoader = loadSupabaseDataContext) {
    this.projectId = path.basename(workingDir).replace(/^project-/, '');
  }
  toGeminiFunction() { return { name: this.name, description: this.description, parameters: { type: 'object', properties: {} } }; }
  async execute(params: unknown = {}, options?: { abortSignal?: AbortSignal }) {
    if (!params || typeof params !== 'object' || Array.isArray(params) || Object.keys(params).length) throw new SupabaseError('Schema inspection accepts no arguments.', 'SUPABASE_INVALID_DATA', 400);
    options?.abortSignal?.throwIfAborted();
    const context = await this.loadContext(this.projectId, requireSupabaseDataActor(this.userId));
    return { success: true, projectId: context.projectId, projectRef: context.config.projectRef, schema: publicSupabaseDataSchema(context.schema), canManage: context.canManage,
      instructions: 'Use only verified tables. Call setup_supabase_data to create requested tables or to materialize client/types for existing tables before using them in source. Reuse the returned physical table mappings; never invent names, read customer rows into context, or expose provider credentials. Private tables require real app sign-in.' };
  }
}
