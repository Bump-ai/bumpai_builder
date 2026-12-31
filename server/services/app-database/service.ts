import ProjectMetadata from "../../models/ProjectMetadata.mongoose.js";
import { touchDatabaseActivity } from "./activity.js";
import { setDatabasePaused } from "./uptime.js";
import {
  AppDatabaseBinding,
  AppAuthStorage,
} from "../../models/AppDatabase.mongoose.js";
import { checkProjectAccess } from "../../utils/workspaceUtils.js";
import {
  AppDatabaseError,
  databaseConfig,
  databaseConfigured,
  projectNames,
} from "./config.js";
import {
  provisionProjectDatabase,
  withProjectTransaction,
} from "./postgres.js";
import { migrateAppAccounts } from "../app-auth/store.js";
import type { AppDatabaseState } from "../../../src/types/app-database.js";
import { claimProjectDatabaseProvider } from "../project-database-provider.js";
export async function databaseActor(
  aiProjectId: string,
  userId?: string,
  manage = true,
) {
  if (!userId || !/^[a-f0-9]{24}$/.test(aiProjectId))
    throw new AppDatabaseError(
      "A signed-in project owner is required.",
      "APP_DATABASE_FORBIDDEN",
      403,
    );
  const project = await ProjectMetadata.findOne({
    aiProjectId,
    status: { $ne: "deleted" },
  });
  const access = await checkProjectAccess(project, userId);
  if (
    !project ||
    !access.hasAccess ||
    (manage && !["owner", "admin"].includes(access.role))
  )
    throw new AppDatabaseError(
      "Only project owners and workspace admins can manage this backend.",
      "APP_DATABASE_FORBIDDEN",
      403,
    );
  return {
    project,
    projectId: String(project._id),
    userId,
    role: access.role,
    canManage: ["owner", "admin"].includes(access.role),
  };
}
export async function ensureProjectBackend(projectId: string) {
  const config = databaseConfig(),
    names = projectNames(projectId);
  if (!await claimProjectDatabaseProvider(projectId, "bump")) {
    throw new AppDatabaseError("This project uses Supabase. Use its connected database for persistent data.", "APP_DATABASE_PROVIDER_CONFLICT", 409);
  }
  await AppDatabaseBinding.init();
  try {
    await AppDatabaseBinding.updateOne(
      { projectId },
      {
        $setOnInsert: {
          environment: config.environment,
          databaseName: names.database,
          status: "provisioning",
          lastDatabaseAccessAt: new Date(),
        },
      },
      { upsert: true },
    );
  } catch (error: any) {
    if (error.code !== 11000) throw error;
  }
  const binding = await AppDatabaseBinding.findOne({ projectId }).select(
    "+databaseName",
  );
  if (
    binding.environment !== config.environment ||
    binding.databaseName !== names.database
  )
    throw new AppDatabaseError(
      "Backend environment identity mismatch.",
      "APP_DATABASE_ENVIRONMENT",
      409,
    );
  if (["removing", "removed", "purging"].includes(binding.status))
    throw new AppDatabaseError(
      "This backend has a removal tombstone. Restore it during its recovery window or contact an operator.",
      "APP_DATABASE_REMOVED",
      409,
    );
  if (binding.status === "paused")
    throw new AppDatabaseError(
      "Resume this backend in Data → Settings.",
      "APP_DATABASE_PAUSED",
      409,
    );
  if(await AppAuthStorage.exists({projectId,storage:'postgres',migrating:true}))throw new AppDatabaseError('Backend maintenance is in progress. Retry setup after it finishes.','APP_DATABASE_BUSY',409);
  // PostgreSQL's advisory lock serializes retries across API/controller replicas.
  try {
    await provisionProjectDatabase(projectId);
    await migrateAppAccounts(projectId);
    const ready=await AppDatabaseBinding.updateOne(
      { projectId,status:{$nin:['paused','removing','removed','purging']} },
      {
        $set: { status: "ready", authStorage: "postgres" },
        $unset: { lastError: 1 },
      },
    );
    if(!ready.matchedCount)throw new AppDatabaseError('Backend lifecycle changed during setup. Refresh before retrying.','APP_DATABASE_BUSY',409);
  } catch (error) {
    await AppDatabaseBinding.updateOne(
      { projectId,status:{$nin:['paused','removing','removed','purging']} },
      {
        $set: {
          status: "failed",
          lastError:
            "Backend setup did not complete. Retry setup or contact an operator.",
        },
      },
    );
    throw error;
  }
}
export async function requireProjectBackend(projectId: string) {
  const binding = await AppDatabaseBinding.findOne({ projectId }).lean();
  if (!binding || binding.status !== "ready")
    throw new AppDatabaseError(
      binding?.status === "paused"
        ? "This backend is paused."
        : "Set up Bump AI Database first.",
      binding?.status === "paused"
        ? "APP_DATABASE_PAUSED"
        : "APP_DATABASE_NOT_READY",
      409,
    );
  if (binding.environment !== databaseConfig().environment)
    throw new AppDatabaseError(
      "Backend environment mismatch.",
      "APP_DATABASE_ENVIRONMENT",
      409,
    );
  await touchDatabaseActivity(projectId);
  return binding;
}
export async function databaseState(
  projectId: string,
  canManage: boolean,
): Promise<AppDatabaseState> {
  const binding = await AppDatabaseBinding.findOne({ projectId }).lean();
  const base = {
    configured: databaseConfigured(),
    status: binding?.status || "not_created",
    canManage,
    revision: 0,
    region: databaseConfigured() ? databaseConfig().region : "Not configured",
    recoverUntil: binding?.recoverUntil,
    purgedAt: binding?.purgedAt,
    ...(binding?.policyWarning?{policyWarning:binding.policyWarning}:{}),
  } as AppDatabaseState;
  if (!base.configured)
    return {
      ...base,
      message:
        "Bump AI Database needs operator configuration for this environment.",
    };
  if (!binding || !["ready", "paused"].includes(binding.status)) return base;
  return withProjectTransaction(
    projectId,
    "owner",
    async (client) => {
      const state = (
        await client.query(
          "SELECT revision,paused,current_setting('server_version') AS version,pg_database_size(current_database())::text AS bytes FROM bump_internal.state",
        )
      ).rows[0];
      return {
        ...base,
        revision: state.revision,
        status: state.paused ? "paused" : "ready",
        version: state.version,
        sizeBytes: Number(state.bytes),
      };
    },
    undefined,
    true,
  );
}
export async function pauseBackend(
  projectId: string,
  paused: boolean,
  recovery = false,
  idleBefore?: Date,
) {
  if (
    await AppDatabaseBinding.exists({
      projectId,
      status: { $in: ["removed", "removing", "purging"] },
    })
  )
    throw new AppDatabaseError(
      "This backend was removed. Use the reviewed recovery action.",
      "APP_DATABASE_REMOVED",
      409,
    );
  if (
    !recovery &&
    (await AppAuthStorage.exists({ projectId, migrating: true }))
  )
    throw new AppDatabaseError(
      "Backend recovery is in progress. Retry after it finishes.",
      "APP_DATABASE_BUSY",
      409,
    );
  await withProjectTransaction(
    projectId,
    "owner",
    async (client) => {
      if (idleBefore) {
        const claim = await AppDatabaseBinding.updateOne(
          { projectId, $or: [
            {status: "ready", lastDatabaseAccessAt: { $lte: idleBefore }},
            {status: "paused", idlePausePending: true},
          ] },
          { $set: { status: "paused", idlePausePending: true, idlePausedAt: new Date() } },
        );
        if (!claim.matchedCount) return;
      }
      await setDatabasePaused(client, paused);
      if (!idleBefore) {
        await AppDatabaseBinding.updateOne(
          {projectId, status: { $in: ["ready", "paused"] }},
          { $set: { status: paused ? "paused" : "ready", ...(!paused && {lastDatabaseAccessAt: new Date()}) },
            $unset: { idlePausePending: 1, idlePausedAt: 1 } },
        );
      }
    },
    undefined,
    false,
    "READ COMMITTED",
    "exclusive",
  );
  if (idleBefore) await AppDatabaseBinding.updateOne(
    {projectId, status: "paused", idlePausePending: true}, { $unset: { idlePausePending: 1 } },
  );
}
