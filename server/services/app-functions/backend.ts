import ProjectMetadata from "../../models/ProjectMetadata.mongoose.js";
import { ProjectSupabaseBinding } from "../../models/ProjectSupabaseBinding.mongoose.js";
import { AppDatabaseBinding } from "../../models/AppDatabase.mongoose.js";
import { isLocalMode } from "../../local/config.js";
import { workspaceSupabaseEnabled } from "../project-database-provider.js";
import { isPublicSupabaseKey, projectRef } from "../supabase/policy.js";
import { AppDatabaseError, databaseConfig } from "../app-database/config.js";
import { requireProjectBackend } from "../app-database/service.js";
import { supabaseFunctionEpoch } from "../supabase/SupabaseFunctionData.js";

export async function findSupabaseFunctionBackend(projectId: string) {
  const binding = await ProjectSupabaseBinding.findOne({ projectId }).select("+publishableKey").lean();
  if (!binding) return null;
  if (await AppDatabaseBinding.exists({ projectId })) return null;
  const project = await ProjectMetadata.findOne({
    _id: projectId, workspaceId: binding.workspaceId, status: { $ne: "deleted" },
  }).select("workspaceId").lean();
  if (!project || (binding.local && !isLocalMode()) || !isPublicSupabaseKey(binding.publishableKey))
    throw new AppDatabaseError("Reconnect the project's Supabase backend.", "APP_FUNCTION_BACKEND_CHANGED", 409);
  const url = binding.local
    ? "http://127.0.0.1:54321"
    : `https://${projectRef(binding.projectRef)}.supabase.co`;
  if (binding.projectUrl !== url) throw new AppDatabaseError("The Supabase backend URL has changed.");
  return {
    kind: "supabase" as const,
    authEpoch: supabaseFunctionEpoch(binding),
    status: await workspaceSupabaseEnabled(String(project.workspaceId)) ? "ready" : "paused",
    url,
    publishableKey: binding.publishableKey as string,
    request: {
      projectId, workspaceId: String(project.workspaceId),
      userId: String(binding.connectedBy), projectRef: String(binding.projectRef),
    },
  };
}

export async function requireFunctionBackend(projectId: string) {
  const supabase = await findSupabaseFunctionBackend(projectId);
  if (!supabase) return { kind: "bump" as const, ...await requireProjectBackend(projectId) };
  if (supabase.status === "paused") {
    throw new AppDatabaseError("Supabase is paused for this workspace.", "APP_DATABASE_PAUSED", 409);
  }
  return supabase;
}

export async function findJobBackend(projectId: string) {
  const supabase = await findSupabaseFunctionBackend(projectId);
  return supabase ?? AppDatabaseBinding.findOne({
    projectId, environment: databaseConfig().environment,
  }).select("status authEpoch").lean();
}
