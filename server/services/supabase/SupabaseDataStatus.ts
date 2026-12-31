import type { SupabaseDataInstallationStatus } from '../../../src/types/supabase-data.js';
import { checkProjectAccess } from '../../utils/workspaceUtils.js';
import { getSupabaseDataContext } from './ProjectSupabaseDataService.js';
import { readSupabaseDataPreviewSnapshot, type SupabaseDataBuildContextLoader, type SupabaseDataPreviewSnapshot } from './SupabaseDataBuildContract.js';
import { assertSupabaseDataRequirements, dataBinding, parseSupabaseDataManifest, publicSupabaseDataSchema, type SupabaseDataGenerationContext, type SupabaseDataManifest } from './SupabaseDataSource.js';
import { SupabaseError } from './policy.js';

interface StatusProject {
  _id: { toString(): string } | string;
  aiProjectId: { toString(): string } | string;
  workspaceId?: { toString(): string } | string;
  userId?: string;
  status?: string;
}
interface StatusDependencies {
  readPreview?: (project: StatusProject) => Promise<SupabaseDataPreviewSnapshot>;
  loadContext?: SupabaseDataBuildContextLoader;
  checkAccess?: typeof checkProjectAccess;
}
const status = (
  state: SupabaseDataInstallationStatus['status'],
  reason: string | undefined,
  proof: SupabaseDataManifest | null,
  previewHasData: boolean | null,
  buildRevision?: string,
): SupabaseDataInstallationStatus => ({
  status: state,
  requiredTables: proof ? publicSupabaseDataSchema({ tables: proof.tables }).tables : [],
  ...(reason ? { reason } : {}),
  previewHasData,
  previewVerified: state === 'ready',
  ...(buildRevision && /^\d+$/.test(buildRevision) ? { buildRevision } : {}),
});

/**
 * Reads the immutable saved preview and current provider metadata only. This
 * does not inspect application rows, start a runner, or assert that frontend
 * placeholders were replaced. Published app state is deliberately not inferred.
 */
export async function getSupabaseDataInstallationStatus(
  project: StatusProject,
  userId: string,
  dependencies: StatusDependencies = {},
): Promise<SupabaseDataInstallationStatus> {
  if (!userId || typeof userId !== 'string' || !project || project.status === 'deleted' ||
      !(await (dependencies.checkAccess || checkProjectAccess)(project, userId)).hasAccess) {
    throw new SupabaseError('You do not have permission to inspect this app’s data setup.', 'SUPABASE_FORBIDDEN', 403);
  }

  let snapshot: SupabaseDataPreviewSnapshot;
  try {
    snapshot = await (dependencies.readPreview || readSupabaseDataPreviewSnapshot)(project);
  } catch (error) {
    const malformed = error instanceof SyntaxError || (error instanceof SupabaseError && error.code === 'SUPABASE_DATA_REBUILD_REQUIRED');
    return status(malformed ? 'needs_rebuild' : 'unavailable', malformed
      ? 'The saved preview’s data configuration cannot be verified. Update the app’s backend and rebuild it.'
      : 'The saved preview could not be checked. Try again shortly.', null, null);
  }
  if (snapshot.manifest === null) {
    return status('not_installed', 'The saved preview does not have an app data backend yet.', null, false, snapshot.buildRevision);
  }

  let proof: SupabaseDataManifest;
  try {
    proof = parseSupabaseDataManifest(snapshot.manifest);
    if (proof.projectId !== String(project._id)) throw new Error('Wrong project proof');
  } catch {
    // A foreign or malformed proof must not reveal another app's schema.
    return status('needs_rebuild', 'The saved preview’s data configuration cannot be verified. Update the app’s backend and rebuild it.', null, null, snapshot.buildRevision);
  }
  if (!proof.tables.length) {
    return status('not_installed', 'The saved preview has a Supabase client, but no app data tables are connected yet.', proof, true, snapshot.buildRevision);
  }

  let context: SupabaseDataGenerationContext;
  try {
    context = await (dependencies.loadContext || getSupabaseDataContext)(String(project.aiProjectId), userId);
  } catch (error) {
    const code = error instanceof SupabaseError ? error.code : '';
    if (code === 'SUPABASE_NOT_CONNECTED') {
      return status('needs_rebuild', 'Reconnect Supabase, then update the app’s backend and rebuild its preview.', proof, true, snapshot.buildRevision);
    }
    const reason = code === 'SUPABASE_REAUTHORIZE' || code === 'SUPABASE_PERMISSION_REQUIRED'
      ? 'Reconnect Supabase with database access to verify this app’s backend.'
      : code === 'SUPABASE_FORBIDDEN' || code === 'SUPABASE_WORKSPACE_ADMIN_REQUIRED'
        ? 'Your current account cannot verify this app’s backend. Ask a workspace owner or admin to check the connection.'
        : 'Supabase could not be checked. Try again shortly.';
    return status('unavailable', reason, proof, true, snapshot.buildRevision);
  }

  try {
    const binding = dataBinding(context.config);
    if (Object.entries(binding).some(([key, value]) => proof[key as keyof SupabaseDataManifest] !== value)) {
      return status('needs_rebuild', 'The saved preview uses a different Supabase connection. Update the app’s backend and rebuild it.', proof, true, snapshot.buildRevision);
    }
    assertSupabaseDataRequirements(proof, context);
  } catch {
    return status('needs_rebuild', 'The saved preview’s tables or access rules changed. Update the app’s backend and rebuild it.', proof, true, snapshot.buildRevision);
  }
  return status('ready', undefined, proof, true, snapshot.buildRevision);
}
