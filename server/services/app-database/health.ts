import {
  AppDatabaseBackup,
  AppDatabaseBinding,
} from "../../models/AppDatabase.mongoose.js";
import { withProjectTransaction } from "./postgres.js";
import { databaseConfig } from "./config.js";
export async function databaseHealth(projectId: string) {
  const measured = await withProjectTransaction(
    projectId,
    "owner",
    async (client) => {
      const state = (
        await client.query(`SELECT pg_database_size(current_database())::text AS bytes,
      (SELECT count(*)::integer FROM pg_stat_activity WHERE datname=current_database()) AS connections,
      xact_commit::text,xact_rollback::text,blks_read::text,blks_hit::text,stats_reset FROM pg_stat_database WHERE datname=current_database()`)
      ).rows[0];
      const relations = (
        await client.query(
          "SELECT COALESCE(sum(pg_total_relation_size(c.oid)),0)::text AS bytes FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='app' AND c.relkind='r'",
        )
      ).rows[0];
      const shared=(await client.query("SELECT count(*)::integer AS connections,current_setting('max_connections')::integer AS maximum FROM pg_stat_activity")).rows[0];
      return {host:{connections:Number(shared.connections),maxConnections:Number(shared.maximum)},project:{
        sizeBytes: Number(state.bytes),
        applicationRelationBytes: Number(relations.bytes),
        connections: Number(state.connections),
        transactionsCommitted: Number(state.xact_commit),
        transactionsRolledBack: Number(state.xact_rollback),
        blocksRead: Number(state.blks_read),
        blocksHit: Number(state.blks_hit),
        statisticsResetAt: state.stats_reset,
      }};
    },
    undefined,
    true,
  );
  const {project,host}=measured;
  const backup = await AppDatabaseBackup.findOne({ projectId, status: "ready" })
      .sort({ createdAt: -1 })
      .select("createdAt")
      .lean(),
    binding = await AppDatabaseBinding.findOne({ projectId }).lean();
  // Warning budgets are not dedicated disks, enforced billing quotas or a host resize.
  const storageWarningBytes =
    databaseConfig().environment === "prod"
      ? 1024 * 1024 * 1024
      : 512 * 1024 * 1024;
  const warnings: string[] = [];
  if (project.sizeBytes >= storageWarningBytes * 0.7)
    warnings.push(
      "Project storage is above 70% of its planning budget. Review growth before raising the budget.",
    );
  if (host && host.connections >= host.maxConnections * 0.7)
    warnings.push(
      "Shared database connections exceed 70% of the server limit. An operator should review admission and reserved headroom.",
    );
  if (
    !backup ||
    Date.now() - new Date(backup.createdAt).getTime() > 36 * 3600_000
  )
    warnings.push("No successful recovery point in the last 36 hours.");
  if (binding?.maintenanceError) warnings.push(binding.maintenanceError);
  return {
    sampledAt: new Date(),
    project,
    storageWarningBytes,
    storageBudgetEnforced: false,
    sharedHost: host ? { ...host, cpu: null, memory: null } : null,
    lastSuccessfulBackupAt: backup?.createdAt ?? null,
    warnings,
    notes: [
      "Project database bytes include account/internal metadata and PostgreSQL overhead.",
      "Host CPU and memory telemetry is unavailable here; these are not dedicated project resources.",
      "Transaction/block counters are PostgreSQL cumulative counters since the reported statistics reset, not billed usage.",
    ],
  };
}
