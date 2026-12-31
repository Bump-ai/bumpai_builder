import { SupabaseError } from './policy.js';

export interface FirstBuildBackendGuidance {
  status: 'connected' | 'not_connected' | 'permission_required' | 'unavailable';
  instructions: string;
}
interface Dependencies {
  loadProject(aiProjectId: string): Promise<{ hasSuccessfulBuild?: boolean } | null>;
  loadContext(aiProjectId: string, userId: string): Promise<{ canManage: boolean }>;
}
const dependencies: Dependencies = {
  async loadProject(aiProjectId) {
    const { default: ProjectMetadata } = await import('../../models/ProjectMetadata.mongoose.js');
    return ProjectMetadata.findOne({ aiProjectId, status: { $ne: 'deleted' } }).select('hasSuccessfulBuild').lean();
  },
  async loadContext(aiProjectId, userId) {
    const { getSupabaseDataContext } = await import('./ProjectSupabaseDataService.js');
    return getSupabaseDataContext(aiProjectId, userId);
  },
};

const common = 'Infer the product’s persistence and app-user account needs from the original brief and planned features. The creator does not need to name Supabase, databases, tables, columns, SQL or RLS. Do not ask technical backend questions. Keep setup instructions in the builder conversation rather than adding Bump infrastructure instructions to the generated app. Static informational content alone does not require a database or login.';
export const FRONTEND_PROTOTYPE_GUIDANCE = 'Generate a complete, usable frontend prototype from the brief now, with realistic fictional sample content and in-memory interactions. Make the requested navigation, search, filters, forms and create/edit/delete interactions work in frontend state where applicable. Do not require a Supabase connection before building, ask the creator to connect first, or replace the requested experience with empty setup screens. Keep prototype changes temporary: do not claim they survive refresh, sync across devices or are shared between real users. For requested login, call setup_app_auth independently of database availability. Never simulate working authentication or collect demo passwords. Briefly explain temporary prototype data in the builder completion message. As optional next steps after the build, the creator can turn on User data saving in Data or app accounts in Users. This is frontend sample content only, not permission to seed a database or import examples.';
const unavailable = (): FirstBuildBackendGuidance => ({
  status: 'unavailable',
  instructions: `${common} The server could not verify this app’s backend availability. This is an unavailable check, not proof that Supabase is disconnected. Do not invent credentials, silently choose a different backend, replace real persistence with localStorage or demo data, or report successful setup. Explain the unavailable check in the builder conversation and that Data can retry it. Existing verified data/auth tools remain authoritative if retried; continue independent frontend work and preserve any existing real integration with visible errors. A failed backend check does not require stopping independent frontend development.`,
});
const permissionRequired = (): FirstBuildBackendGuidance => ({
  status: 'permission_required',
  instructions: `${common} The current creator is not verified as able to manage this app’s database. Do not provision tables or change access rules under a different identity. An app owner or workspace admin can enable real backend setup later in Data. Continue permitted frontend work while preserving any existing integration, without simulated working login or false claims of durable saving.`,
});

/** Read-only request context from the actual project/actor; never a model or client capability. */
export async function getFirstBuildBackendGuidance(
  aiProjectId: string,
  userId: string | undefined,
  hasSuccessfulBuild: boolean,
  options: { abortSignal?: AbortSignal; dependencies?: Dependencies } = {},
): Promise<FirstBuildBackendGuidance | null> {
  options.abortSignal?.throwIfAborted();
  if (hasSuccessfulBuild) return null;
  if (!userId || !/^[a-f0-9]{24}$/.test(aiProjectId)) return permissionRequired();
  const loaders = options.dependencies || dependencies;
  try {
    const project = await loaders.loadProject(aiProjectId);
    options.abortSignal?.throwIfAborted();
    if (!project) return unavailable();
    // Context may have been fetched during a failed attempt; successful build
    // state is the durable boundary between first-build setup and later edits.
    if (project.hasSuccessfulBuild) return null;
  } catch {
    options.abortSignal?.throwIfAborted();
    return unavailable();
  }
  try {
    const context = await loaders.loadContext(aiProjectId, userId);
    options.abortSignal?.throwIfAborted();
    if (!context.canManage) return permissionRequired();
    return {
      status: 'connected',
      instructions: `${common} The server verified this app’s current Supabase binding, database metadata access and the actual creator’s management permission. For features that must retain records across reloads or devices, implement the complete supported backend in this first build: inspect get_supabase_schema, infer the minimal entities and fields, call setup_supabase_data, and connect the app’s real read/create/update/delete flows using the maintained client and returned table mappings. Do not defer this to a later Data setup step when the connection is ready. Default personal records to private per-user ownership; use public_read only for content intended for everyone. For requested app accounts, call setup_app_auth independently. Its native sessions do not satisfy existing Supabase RLS: preserve legacy database integrations and report that connecting native accounts to private database rows requires a separate data migration. Do not install legacy Supabase authentication or claim native sessions authorize those rows. Do not add unnecessary auth to a public read-only or static app. Start private tables empty. This guidance does not authorize example imports: import_supabase_examples is usable only when independently granted for existing public examples; never invent seed records or use a browser/admin workaround. Show loading, empty, error and confirmed-success states and never fall back to fake saving or localStorage persistence. Finish with build_project so the existing source-binding, schema and RLS contracts are checked. Verify the primary save/read/reload journey before claiming it works. Provider email configuration, storage uploads, server functions and other unsupported capabilities must be reported accurately, not claimed as automatically provisioned.`,
    };
  } catch (error) {
    options.abortSignal?.throwIfAborted();
    if (error instanceof SupabaseError && error.code === 'SUPABASE_NOT_CONNECTED') return {
      status: 'not_connected',
      instructions: `${common} No usable Supabase project is bound to this app. Workspace account authorization alone does not select an app database. Do not reuse another app’s project, create a provider project, or invent credentials. ${FRONTEND_PROTOTYPE_GUIDANCE}`,
    };
    if (error instanceof SupabaseError && error.code === 'SUPABASE_FORBIDDEN') return permissionRequired();
    return unavailable();
  }
}
