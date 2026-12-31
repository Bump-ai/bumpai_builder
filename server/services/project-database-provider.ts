import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { AppDatabaseBinding } from '../models/AppDatabase.mongoose.js';
import { ProjectSupabaseBinding } from '../models/ProjectSupabaseBinding.mongoose.js';
import Workspace from '../models/Workspace.mongoose.js';

type Provider = 'bump' | 'supabase';

export async function projectDatabaseProvider(projectId: string): Promise<Provider | undefined> {
  const [project, native, supabase] = await Promise.all([
    ProjectMetadata.findById(projectId).select('databaseProvider').lean(),
    AppDatabaseBinding.exists({ projectId }),
    ProjectSupabaseBinding.exists({ projectId }),
  ]);
  // A native claim is effective even before provisioning creates its binding.
  if (native || project?.databaseProvider === 'bump') return 'bump';
  return supabase ? 'supabase' : project?.databaseProvider;
}

/** A single project document arbitrates concurrent native and Supabase setup. */
export async function claimProjectDatabaseProvider(projectId: string, provider: Provider) {
  const existing = await projectDatabaseProvider(projectId);
  if (existing && existing !== provider) return false;
  const result = await ProjectMetadata.updateOne({
    _id: projectId, status: { $ne: 'deleted' },
    $or: [{ databaseProvider: provider }, { databaseProvider: { $exists: false } }],
  }, { $set: { databaseProvider: provider } });
  return result.matchedCount === 1;
}

export async function workspaceSupabaseEnabled(workspaceId: string) {
  const workspace = await Workspace.findById(workspaceId).select('supabaseConnectorEnabled').lean();
  return Boolean(workspace && workspace.supabaseConnectorEnabled !== false);
}
