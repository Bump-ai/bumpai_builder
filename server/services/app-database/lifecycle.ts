import { randomUUID } from "node:crypto";
import { setDatabasePaused } from "./uptime.js";
import {
  AppDatabaseBinding,
  AppAuthStorage,
  AppDatabaseBackup,
} from "../../models/AppDatabase.mongoose.js";
import { AppFunction } from "../../models/AppFunction.mongoose.js";
import { AppJob, AppJobOccurrence } from "../../models/AppJob.mongoose.js";
import {
  databaseConfig,
  projectNames,
  quoteIdentifier as q,
  AppDatabaseError,
} from "./config.js";
import { getDatabaseSchema, assertDatabaseVerified } from "./schema.js";
import {
  withProjectTransaction,
  closeProjectDatabasePools,
  createDatabaseControlClient,
} from "./postgres.js";
import { createProjectBackup } from "./backups.js";
import { signDatabaseReview, verifyDatabaseReview } from "./reviews.js";
import { createStorage } from "../../local/storage.js";
import { getProjectsBucketName } from "../../utils/runtimeStorageConfig.js";
export async function reviewDatabaseRemoval(
  projectId: string,
  actor: string,
  projectName: string,
) {
  const binding = await AppDatabaseBinding.findOne({
    projectId,
    environment: databaseConfig().environment,
    status: { $in: ["ready", "paused"] },
  }).lean();
  if (!binding)
    throw new AppDatabaseError("A ready or paused backend is required.");
  const schema = await getDatabaseSchema(projectId);
  return {
    token: signDatabaseReview(projectId, actor, "remove-backend", {
      authEpoch: binding.authEpoch,
      revision: schema.revision,
      projectName,
    }),
    projectName,
    tables: schema.tables.length,
    recoveryDays: 7,
    finalBackupRequired: true,
    instructions:
      "Removal immediately stops app data, authentication, functions and jobs. Database contents remain private for seven days, then are purged. Source/static hosting is preserved. Restoring the quarantine does not automatically enable jobs/functions.",
  };
}
export async function removeProjectDatabase(
  projectId: string,
  actor: string,
  projectName: string,
  input: any,
) {
  const review = verifyDatabaseReview(
    input?.reviewToken,
    projectId,
    actor,
    "remove-backend",
  );
  if (input?.confirmation !== projectName || review.projectName !== projectName)
    throw new AppDatabaseError(
      "Type the exact project name to confirm removal.",
    );
  const names = projectNames(projectId),
    binding = await AppDatabaseBinding.findOne({
      projectId,
      environment: databaseConfig().environment,
    })
      .select("+databaseName")
      .lean();
  if (
    !binding ||
    binding.databaseName !== names.database ||
    !["ready", "paused"].includes(binding.status) ||
    binding.authEpoch !== review.authEpoch ||
    (await getDatabaseSchema(projectId)).revision !== review.revision
  )
    throw new AppDatabaseError(
      "Backend changed after review. Review again.",
      "APP_DATABASE_REVIEW_REQUIRED",
      409,
    );
  const removalId = randomUUID(),
    now = new Date(),
    recoverUntil = new Date(now.getTime() + 7 * 86400000);
  const claimed = await AppDatabaseBinding.updateOne(
    { projectId, authEpoch: review.authEpoch, status: binding.status },
    {
      $set: {
        status: "removing",
        removalId,
        removedAt: now,
        recoverUntil,
        removalLeaseUntil: new Date(Date.now() + 15 * 60_000),
      },
      $inc: { authEpoch: 1 },
    },
  );
  if (claimed.modifiedCount !== 1)
    throw new AppDatabaseError(
      "Backend changed during review.",
      "APP_DATABASE_CONFLICT",
      409,
    );
  const locked = await AppAuthStorage.findOneAndUpdate(
    {
      projectId,
      storage: "postgres",
      migrating: false,
      leases: { $not: { $elemMatch: { expiresAt: { $gt: now } } } },
    },
    { $set: { migrating: true } },
    { returnDocument: "after" },
  ).lean();
  if (!locked) {
    await AppDatabaseBinding.updateOne(
      { projectId, removalId, status: "removing" },
      {
        $set: { status: binding.status },
        $unset: { removalId: 1, removedAt: 1, recoverUntil: 1 },
      },
    );
    throw new AppDatabaseError(
      "Active account/function requests must drain before removal. Retry shortly.",
      "APP_DATABASE_BUSY",
      409,
    );
  }
  try {
    await withProjectTransaction(
      projectId,
      "owner",
      async (client) => {
        if (
          (await client.query("SELECT revision FROM bump_internal.state"))
            .rows[0].revision !== review.revision
        )
          throw new AppDatabaseError(
            "Schema changed after removal review. Recover the quarantine before reviewing again.",
            "APP_DATABASE_CONFLICT",
            409,
          );
        await setDatabasePaused(client, true);
      },
      undefined,
      false,
      "READ COMMITTED",
      "exclusive",
    );
    const backup = await createProjectBackup(projectId);
    await AppDatabaseBinding.updateOne(
      { projectId, removalId, status: "removing" },
      { $set: { removalBackupId: backup.id } },
    );
    // From this point failure remains fenced and is recoverable via the tombstone.
    await withProjectTransaction(
      projectId,
      "owner",
      async (client) => {
        await client.query(
          "CREATE TABLE IF NOT EXISTS bump_internal.removal (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),project_id text NOT NULL,environment text NOT NULL,removal_id text NOT NULL)",
        );
        await client.query(
          "INSERT INTO bump_internal.removal(singleton,project_id,environment,removal_id) VALUES(true,$1,$2,$3) ON CONFLICT(singleton) DO UPDATE SET project_id=excluded.project_id,environment=excluded.environment,removal_id=excluded.removal_id",
          [projectId, databaseConfig().environment, removalId],
        );
        await client.query(
          "DELETE FROM auth.sessions; DELETE FROM auth.requests",
        );
      },
      undefined,
      false,
      "READ COMMITTED",
      "exclusive",
    );
    await stopRemovedWorkloads(projectId);
    await AppDatabaseBinding.updateOne(
      { projectId, removalId, status: "removing" },
      { $set: { status: "removed" }, $unset: { removalLeaseUntil: 1 } },
    );
    return { removed: true, recoverUntil, safetyBackupId: backup.id };
  } catch (error) {
    await AppDatabaseBinding.updateOne(
      { projectId, removalId, status: "removing" },
      { $set: { removalLeaseUntil: new Date() } },
    );
    throw error;
  }
}
async function stopRemovedWorkloads(projectId: string) {
  await AppFunction.updateMany(
    { projectId },
    { $set: { status: "paused" }, $inc: { revision: 1 } },
  );
  await AppJob.updateMany(
    { projectId },
    { $set: { enabled: false }, $inc: { revision: 1 } },
  );
  await AppJobOccurrence.updateMany(
    { projectId, status: { $in: ["queued", "retry_wait"] } },
    { $set: { status: "skipped", errorCode: "APP_DATABASE_REMOVED" } },
  );
}
export async function undoDatabaseRemoval(projectId: string) {
  const binding = await AppDatabaseBinding.findOne({
    projectId,
    environment: databaseConfig().environment,
    status: { $in: ["removing", "removed"] },
    recoverUntil: { $gt: new Date() },
    purgedAt: { $exists: false },
  }).lean();
  if (!binding)
    throw new AppDatabaseError(
      "The recovery window has ended or this backend is not in quarantine.",
      "APP_DATABASE_REMOVAL_EXPIRED",
      409,
    );
  if (binding.status === "removing" && binding.removalLeaseUntil > new Date())
    throw new AppDatabaseError(
      "Removal is still running. Wait for it to finish or reach its deadline.",
      "APP_DATABASE_BUSY",
      409,
    );
  await assertDatabaseVerified(projectId);
  await stopRemovedWorkloads(projectId);
  await withProjectTransaction(
    projectId,
    "owner",
    async (client) => {
      await setDatabasePaused(client, true);
      await client.query(
        "DELETE FROM auth.sessions; DELETE FROM auth.requests",
      );
    },
    undefined,
    false,
    "READ COMMITTED",
    "exclusive",
  );
  const changed = await AppDatabaseBinding.updateOne(
    {
      projectId,
      status: { $in: ["removing", "removed"] },
      removalId: binding.removalId,
      recoverUntil: { $gt: new Date() },
      purgedAt: { $exists: false },
    },
    {
      $set: { status: "paused" },
      $inc: { authEpoch: 1 },
      $unset: {
        removalId: 1,
        removedAt: 1,
        recoverUntil: 1,
        removalBackupId: 1,
      },
    },
  );
  if (changed.modifiedCount !== 1)
    throw new AppDatabaseError(
      "Removal changed. Contact an operator before resuming.",
      "APP_DATABASE_CONFLICT",
      409,
    );
  await AppAuthStorage.updateOne(
    { projectId, storage: "postgres" },
    { $set: { migrating: false } },
  );
  return {
    recovered: true,
    status: "paused",
    instructions:
      "Review data and resume the backend. Re-enable compatible functions/jobs deliberately; sessions remain revoked.",
  };
}
export async function purgeOneRemovedDatabase(now = new Date()) {
  const binding = await AppDatabaseBinding.findOne({
    environment: databaseConfig().environment,
    status: { $in: ["removed", "purging"] },
    recoverUntil: { $lte: now },
    purgedAt: { $exists: false },
  })
    .select("+databaseName")
    .lean();
  if (!binding) return false;
  const projectId = String(binding.projectId),
    names = projectNames(projectId);
  if (
    binding.databaseName !== names.database ||
    !/^[a-f0-9-]{36}$/.test(binding.removalId)
  )
    throw new Error("Removed database identity mismatch.");
  const control = await createDatabaseControlClient();
  await control.connect();
  try {
    await control.query("SELECT pg_advisory_lock(hashtextextended($1, 913))", [
      names.database,
    ]);
    const current = await AppDatabaseBinding.findOneAndUpdate(
      {
        _id: binding._id,
        status: { $in: ["removed", "purging"] },
        removalId: binding.removalId,
        recoverUntil: { $lte: now },
        purgedAt: { $exists: false },
      },
      { $set: { status: "purging" } },
      { returnDocument: "after" },
    ).lean();
    if (!current) return false;
    const exists = await control.query(
      "SELECT 1 FROM pg_database WHERE datname=$1",
      [names.database],
    );
    if (exists.rowCount) {
      const marker = await withProjectTransaction(
        projectId,
        "owner",
        (client) =>
          client.query(
            "SELECT project_id,environment,removal_id FROM bump_internal.removal",
          ),
      );
      if (
        marker.rows.length !== 1 ||
        marker.rows[0].project_id !== projectId ||
        marker.rows[0].environment !== databaseConfig().environment ||
        marker.rows[0].removal_id !== binding.removalId
      )
        throw new Error("Removed database ownership marker mismatch.");
      await closeProjectDatabasePools(projectId);
      await control.query(`DROP DATABASE ${q(names.database)} WITH (FORCE)`);
    }
    for (const role of [names.runtime, names.manager, names.auth, names.owner])
      await control.query(`DROP ROLE IF EXISTS ${q(role)}`);
    await createStorage()
      .bucket(getProjectsBucketName())
      .deleteFiles({ prefix: `database-backups/${projectId}/` });
    await AppDatabaseBackup.deleteMany({ projectId });
    await AppDatabaseBinding.updateOne(
      { _id: binding._id, removalId: binding.removalId },
      { $set: { purgedAt: now, status: "removed" } },
    );
    // Keep both authority and tombstone. Retained Mongo snapshots never become active.
    return true;
  } finally {
    await control
      .query("SELECT pg_advisory_unlock(hashtextextended($1,913))", [
        names.database,
      ])
      .catch(() => {});
    await control.end();
  }
}
