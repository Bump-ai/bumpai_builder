import { randomUUID } from "node:crypto";
import {
  AppDatabaseBinding,
  AppDatabaseBackup,
} from "../../models/AppDatabase.mongoose.js";
import { databaseConfigured, databaseConfig, projectNames } from "./config.js";
import { createProjectBackup } from "./backups.js";
import { createStorage } from "../../local/storage.js";
import { getProjectsBucketName } from "../../utils/runtimeStorageConfig.js";
import { projectConnectionCounts, projectDiskSizes, withProjectTransaction } from "./postgres.js";
import mongoose from "mongoose";
import { startBackendOperations } from "./operations.js";
import { purgeOneRemovedDatabase } from "./lifecycle.js";
import { DATABASE_IDLE_MS, touchDatabaseActivity } from "./activity.js";
import { pauseBackend } from "./service.js";
import { initializeDatabaseHours } from "./uptime.js";

import { sampleInstanceHistory } from "./resource-history.js";

const DAY = 86_400_000;
async function sampleProjectDisk(now: Date) {
  const environment = databaseConfig().environment;
  const cutoff = new Date(+now - 15 * 60_000);
  const bindings = await AppDatabaseBinding.find({
    environment, status: { $in: ["ready", "paused"] },
    $or: [{ diskSampledAt: { $exists: false } }, { diskSampledAt: { $lte: cutoff } }],
  }).select("projectId").sort({diskSampledAt: 1, _id: 1}).limit(20).lean();
  if (!bindings.length) return;
  const sizes = await projectDiskSizes(bindings.map(row => String(row.projectId)));
  await AppDatabaseBinding.bulkWrite(bindings.map(binding => ({
    updateOne: {
      filter: { _id: binding._id, environment, status: { $in: ["ready", "paused"] } },
      update: { $set: { diskSampledAt: now, diskBytes: sizes.get(projectNames(String(binding.projectId)).database) ?? null } },
      timestamps: false,
    },
  })));
}

async function sampleDatabaseConnections() {
  const now = new Date();
  const samples = mongoose.connection.collection<{ _id: string; sampledAt?: Date; leaseUntil?: Date }>("operationalSql");
  const id = databaseConfig().environment;
  try {
    const lease = await samples.updateOne({ _id: id, $or: [{ leaseUntil: { $lte: now } }, { leaseUntil: { $exists: false } }] },
      { $set: { leaseUntil: new Date(now.getTime() + 55_000) } }, { upsert: true });
    if (!lease.modifiedCount && !lease.upsertedCount) return;
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return;
    throw error;
  }
  void sampleProjectDisk(now).catch(() => console.warn("[Operations] Project disk sampling failed"));
  void sampleInstanceHistory(now).catch(() => console.warn("[Operations] SQL instance history unavailable"));
  const connections = await projectConnectionCounts();
  await samples.updateOne({ _id: id, leaseUntil: new Date(now.getTime() + 55_000) },
    { $set: { sampledAt: now, connections } });
}
// One project per tick and an atomic cross-replica lease. Failed projects back off
// rather than blocking every other project's recovery points.
export async function maintainOneProject(now = new Date()) {
  if (!databaseConfigured()) return false;
  const owner = randomUUID();
  const binding = await AppDatabaseBinding.findOneAndUpdate(
    {
      environment: databaseConfig().environment,
      $or: [
        {status: "ready"},
        {status: "paused", idlePausedAt: { $exists: false }},
        {status: "paused", idlePausePending: true},
      ],
      $and: [
        {
          $or: [
            { maintenanceLeaseUntil: { $exists: false } },
            { maintenanceLeaseUntil: { $lte: now } },
          ],
        },
        {
          $or: [
            { maintenanceAfter: { $exists: false } },
            { maintenanceAfter: { $lte: now } },
          ],
        },
      ],
    },
    {
      $set: {
        maintenanceOwner: owner,
        maintenanceLeaseUntil: new Date(now.getTime() + 10 * 60_000),
      },
    },
    { sort: { maintenanceAfter: 1 }, returnDocument: "after" },
  ).lean();
  if (!binding) return false;
  const projectId = String(binding.projectId);
  try {
    const idleBefore = new Date(now.getTime() - DATABASE_IDLE_MS - 60_000);
    if (binding.idlePausePending || (binding.status === "ready" && binding.lastDatabaseAccessAt && binding.lastDatabaseAccessAt <= idleBefore)) {
      await pauseBackend(projectId, true, false, idleBefore);
      return true;
    }
    if (!binding.databaseHoursInitialized) {
      await withProjectTransaction(projectId, "owner", initializeDatabaseHours, undefined, false, "READ COMMITTED", "exclusive");
      await AppDatabaseBinding.updateOne({ _id: binding._id }, { $set: { databaseHoursInitialized: true } });
    }
    if (binding.status === "ready" && !binding.lastDatabaseAccessAt) {
      // Existing bindings get a full observation week following an upgrade.
      await touchDatabaseActivity(projectId, now);
    }
    const guestCursor = await withProjectTransaction(
      projectId,
      "auth",
      async (client) => {
        for (const table of ["sessions", "requests"])
          await client.query(
            `DELETE FROM auth.${table} WHERE data->>'expiresAt' < $1`,
            [now.toISOString()],
          );
        // Required application links can intentionally retain an expired guest's
        // identity. Expiry still denies login; it must not prevent daily backups.
        let expired = await client.query<{ id: string }>(
          "SELECT id FROM auth.users WHERE data->>'isAnonymous'='true' AND data->>'guestExpiresAt' < $1 AND id>$2 ORDER BY id LIMIT 100",
          [now.toISOString(), binding.maintenanceGuestCursor || ""],
        );
        if (!expired.rows.length && binding.maintenanceGuestCursor)
          expired = await client.query<{ id: string }>(
            "SELECT id FROM auth.users WHERE data->>'isAnonymous'='true' AND data->>'guestExpiresAt' < $1 ORDER BY id LIMIT 100",
            [now.toISOString()],
          );
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
        for (const { id } of expired.rows) {
          await client.query("SAVEPOINT expired_guest");
          try {
            await client.query(
              "DELETE FROM auth.users WHERE id=$1 AND data->>'isAnonymous'='true' AND data->>'guestExpiresAt' < $2",
              [id, now.toISOString()],
            );
          } catch (error) {
            await client.query("ROLLBACK TO SAVEPOINT expired_guest");
            if ((error as { code?: string }).code !== "23503") throw error;
          }
          await client.query("RELEASE SAVEPOINT expired_guest");
        }
        return expired.rows.at(-1)?.id || "";
      },
    );
    await AppDatabaseBinding.updateOne(
      { _id: binding._id, maintenanceOwner: owner },
      { $set: { maintenanceGuestCursor: guestCursor } },
    );
    if (
      !binding.lastBackupAt ||
      now.getTime() - new Date(binding.lastBackupAt).getTime() >= DAY
    ) {
      await createProjectBackup(projectId);
      await AppDatabaseBinding.updateOne(
        { _id: binding._id, maintenanceOwner: owner },
        { $set: { lastBackupAt: now } },
      );
    }
    const old = await AppDatabaseBackup.find({
      projectId,
      status: "ready",
      createdAt: { $lt: new Date(now.getTime() - 7 * DAY) },
    })
      .select("+object")
      .limit(20)
      .lean();
    for (const backup of old) {
      const prefix = `database-backups/${projectId}/`;
      if (
        !backup.object?.startsWith(prefix) ||
        backup.object !== `${prefix}${backup.id}.json.gz`
      )
        throw new Error("Backup retention identity mismatch.");
      await createStorage()
        .bucket(getProjectsBucketName())
        .file(backup.object)
        .delete({ ignoreNotFound: true });
      await AppDatabaseBackup.deleteOne({ _id: backup._id, projectId });
    }
    await AppDatabaseBinding.updateOne(
      { _id: binding._id, maintenanceOwner: owner },
      {
        $set: { maintenanceAfter: new Date(now.getTime() + 60 * 60_000) },
        $unset: { maintenanceError: 1 },
      },
    );
  } catch (error: any) {
    const deferred = error?.code === "APP_DATABASE_ARCHIVE_BUSY";
    await AppDatabaseBinding.updateOne(
      { _id: binding._id, maintenanceOwner: owner },
      {
        $set: {
          maintenanceAfter: new Date(
            now.getTime() + (deferred ? 5 : 60) * 60_000,
          ),
          maintenanceError:
            "Scheduled backend maintenance failed. An operator should inspect backups and service health.",
        },
      },
    );
    if (!deferred)
      console.error("[AppDatabase] Scheduled maintenance failed", {
        projectId,
      });
  } finally {
    await AppDatabaseBinding.updateOne(
      { _id: binding._id, maintenanceOwner: owner },
      { $unset: { maintenanceOwner: 1, maintenanceLeaseUntil: 1 } },
    );
  }
  return true;
}
export function startDatabaseMaintenance() {
  if (!databaseConfigured() || process.env.ROLE === "prewarm_worker")
    return () => {};
  const stopOperations = startBackendOperations();
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void (async () => {
      void sampleDatabaseConnections().catch(() => console.warn("[Operations] Database session sample unavailable"));
      await purgeOneRemovedDatabase();
      for (let i = 0; i < 5; i++) if (!(await maintainOneProject())) break;
    })()
      .catch(() => console.error("[AppDatabase] Maintenance admission failed"))
      .finally(() => {
        running = false;
      });
  }, 60_000);
  timer.unref();
  return () => {
    clearInterval(timer);
    stopOperations();
  };
}
