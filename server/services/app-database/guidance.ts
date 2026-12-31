import { databaseConfigured } from "./config.js";
import { databaseActor, databaseState } from "./service.js";
import { databaseAccessInstructions } from "./access.js";
export async function getFirstBuildBackendGuidance(
  aiProjectId: string,
  userId: string | undefined,
  hasSuccessfulBuild: boolean,
  options: { abortSignal?: AbortSignal } = {},
) {
  if (hasSuccessfulBuild) return null;
  options.abortSignal?.throwIfAborted();
  try {
    const actor = await databaseActor(aiProjectId, userId);
    const state = await databaseState(actor.projectId, actor.canManage);
    return {
      status: state.status,
      instructions: databaseConfigured()
        ? "Bump AI Database is available. If the creator only asks to enable it for this project, call setup_app_database with provisionOnly: true and confirm success. For a requested saved-data workflow, infer the smallest persistent data model, call setup_app_database, inspect get_app_database_schema, plan_app_database_access, apply_app_database_migration, and wire the maintained client. For visitor accounts/private records call setup_app_auth. Tables start empty unless the creator explicitly requests sample imports. Public read-only content needs no login UI. Static sites need no backend. For app changes, follow tool results, verify real save/read/reload behavior, then build_project. Never fake persistence or use another project’s database. " +
          databaseAccessInstructions.join("\n")
        : "Bump AI Database needs operator configuration in this environment. Continue independent frontend work with clearly temporary sample interactions; never claim durable saving. Requested native accounts still use setup_app_auth. Do not connect Supabase, invent credentials or simulate successful authentication.",
    };
  } catch {
    return {
      status: "unavailable",
      instructions:
        "Backend metadata or project authorization is unavailable. Preserve any existing real integration, report the backend issue and continue independent permitted work. Never replace an existing database with fake persistence.",
    };
  }
}
