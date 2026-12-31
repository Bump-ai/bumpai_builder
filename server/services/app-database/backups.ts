import { createHash, randomBytes, randomUUID } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import {
  AppDatabaseBackup,
  AppAuthStorage,
  AppDatabaseBinding,
} from "../../models/AppDatabase.mongoose.js";
import {
  AppDatabaseError,
  databaseConfig,
  projectNames,
  quoteIdentifier as q,
} from "./config.js";
import {
  withProjectTransaction,
  provisionProjectDatabase,
  closeProjectDatabasePools,
  createDatabaseControlClient,
  boundedQuery,
} from "./postgres.js";
import {
  assertDatabaseVerified,
  applyDatabaseMigration,
  parseTableDefinitions,
  getDatabaseSchema,
} from "./schema.js";
import { planDatabaseAccess, expectedAccess } from "./access.js";
import { pauseBackend } from "./service.js";
import { createStorage } from "../../local/storage.js";
import { getProjectsBucketName } from "../../utils/runtimeStorageConfig.js";
import { dependencyOrder } from "./relationships.js";
import {
  createArchive,
  uploadArchive,
  removeArchive,
  downloadArchive,
  archiveHeader,
  restoreArchiveRows,
} from "./archive.js";
import { reserveArchiveCapacity } from "./admission.js";
import { MAX_MANAGED_TABLES } from "./limits.js";
import { canonical } from "./access.js";
import {
  prepareAccountRecovery,
  restoreAccountRecord,
  finishAccountRecovery,
  assertPreservedTableRelationships,
  assertAccountRecoveryCompatible,
} from "./account-recovery.js";
import { recoveryMigrationBatches } from "./recovery-schema.js";
import { columnOptions } from "./column-rules.js";
const MAX_BYTES = 32 * 1024 * 1024;
type Snapshot = {
  version: 1;
  projectId: string;
  revision: number;
  definitions: any[];
  tables: Record<string, any[]>;
  auth: Record<string, any[]>;
};
async function snapshot(
  projectId: string,
  includeAuth: boolean,
): Promise<Snapshot> {
  const release = await reserveArchiveCapacity();
  try {
    return await snapshotReserved(projectId, includeAuth);
  } finally {
    await release();
  }
}
async function snapshotReserved(
  projectId: string,
  includeAuth: boolean,
): Promise<Snapshot> {
  await assertDatabaseVerified(projectId);
  return withProjectTransaction(
    projectId,
    "owner",
    async (client) => {
      const revision = (
        await client.query("SELECT revision FROM bump_internal.state")
      ).rows[0].revision;
      const definitions = (
        await client.query(
          "SELECT definition FROM bump_internal.tables ORDER BY name",
        )
      ).rows.map((row) => row.definition);
      const result: Snapshot = {
        version: 1,
        projectId,
        revision,
        definitions,
        tables: {},
        auth: {},
      };
      await client.query(
        `SET LOCAL ROLE ${q(projectNames(projectId).manager)}`,
      );
      for (const definition of definitions) {
        if (definition.viewOf) {
          result.tables[definition.name] = [];
          continue;
        }
        result.tables[definition.name] = (
          await boundedQuery(
            client,
            `SELECT * FROM app.${q(definition.name)} LIMIT 10001`,
            [],
            10001,
            MAX_BYTES,
          )
        ).rows;
        if (
          result.tables[definition.name].length > 10000 ||
          Buffer.byteLength(JSON.stringify(result)) > MAX_BYTES
        )
          throw new AppDatabaseError(
            "This project exceeds the synchronous export limit. An operator must use the managed backup service.",
          );
      }
      await client.query(`SET LOCAL ROLE ${q(projectNames(projectId).owner)}`);
      if (includeAuth)
        for (const table of ["users", "settings"]) {
          result.auth[table] = (
            await boundedQuery(
              client,
              `SELECT id,data FROM auth.${q(table)} LIMIT 10001`,
              [],
              10001,
              MAX_BYTES,
            )
          ).rows;
          if (result.auth[table].length > 10000)
            throw new AppDatabaseError(
              "This project exceeds the synchronous account-backup limit.",
            );
        }
      if (Buffer.byteLength(JSON.stringify(result)) > MAX_BYTES)
        throw new AppDatabaseError(
          "Backup exceeds 32 MB. An operator must use managed backup.",
        );
      return result;
    },
    undefined,
    false,
    "REPEATABLE READ",
  );
}
export async function listProjectBackups(projectId: string) {
  return AppDatabaseBackup.find({ projectId, status: "ready" })
    .select("id createdAt revision sizeBytes -_id")
    .sort({ createdAt: -1 })
    .limit(30)
    .lean();
}
export async function createProjectBackup(projectId: string) {
  const id = randomUUID(),
    record = await AppDatabaseBackup.create({
      projectId,
      id,
      status: "creating",
    });
  let archive: Awaited<ReturnType<typeof createArchive>> | undefined;
  try {
    archive = await createArchive(projectId, true);
    const object = `database-backups/${projectId}/${id}.json.gz`;
    const generation = await uploadArchive(archive, object);
    await AppDatabaseBackup.updateOne(
      { _id: record._id },
      {
        $set: {
          status: "ready",
          formatVersion: 2,
          generation,
          revision: archive.header.revision,
          sizeBytes: archive.sizeBytes,
          checksum: archive.checksum,
          object,
        },
      },
    );
    return {
      id,
      createdAt: record.createdAt,
      revision: archive.header.revision,
      sizeBytes: archive.sizeBytes,
    };
  } catch (error) {
    await AppDatabaseBackup.updateOne(
      { _id: record._id },
      { $set: { status: "failed" } },
    );
    throw error;
  } finally {
    if (archive) await removeArchive(archive);
  }
}
export async function exportProjectData(projectId: string) {
  const data = await snapshot(projectId, false);
  return {
    version: data.version,
    revision: data.revision,
    definitions: data.definitions,
    tables: data.tables,
  };
}
async function restoreRows(
  projectId: string,
  data: Snapshot,
  recoveryId?: string,
) {
  return withProjectTransaction(projectId, "owner", async (client) => {
    const definitions = (
      await client.query(
        "SELECT definition FROM bump_internal.tables ORDER BY name",
      )
    ).rows.map((row) => row.definition);
    // Current schemas are preserved. A source/database rollback never drops unrelated/new tables.
    const truncate = definitions.filter(
      (definition) =>
        !definition.viewOf && Object.hasOwn(data.tables, definition.name),
    );
    if (truncate.length)
      await client.query(
        `TRUNCATE ${truncate.map((definition) => `app.${q(definition.name)}`).join(",")}`,
      );
    // Restore native identities before app rows. ON DELETE SET NULL must not clear freshly restored links.
    await prepareAccountRecovery(client);
    for (const table of ["users", "settings"])
      for (const record of data.auth[table] || []) {
        await restoreAccountRecord(client, table, record, data.projectId);
      }
    await finishAccountRecovery(client);
    await client.query(`SET LOCAL ROLE ${q(projectNames(projectId).manager)}`);
    for (const definition of dependencyOrder(data.definitions)) {
      if (definition.viewOf) continue;
      const allowed = new Set([
        "id",
        "created_at",
        "user_id",
        ...definition.columns.map((column: any) => column.name),
      ]);
      for (const row of data.tables[definition.name]) {
        const entries = Object.entries(row);
        if (!entries.length || entries.some(([key]) => !allowed.has(key)))
          throw new AppDatabaseError(
            "Backup contains an unexpected application field.",
          );
        await client.query(
          `INSERT INTO app.${q(definition.name)}(${entries.map(([key]) => q(key)).join(",")}) VALUES(${entries.map((_, i) => `$${i + 1}`).join(",")})`,
          entries.map(([key, value]) =>
            value !== null &&
            definition.columns.find((column: any) => column.name === key)
              ?.type === "json"
              ? JSON.stringify(value)
              : value,
          ),
        );
      }
    }
    await client.query(`SET LOCAL ROLE ${q(projectNames(projectId).owner)}`);
    await client.query("DELETE FROM bump_internal.operations");
    if (recoveryId)
      await client.query(
        "INSERT INTO bump_internal.operations(id,request_hash,actor,result) VALUES($1,$2,$3,$4)",
        [
          `recovery:${recoveryId}`,
          recoveryId,
          "backend-recovery",
          { projectId, committed: true },
        ],
      );
  });
}
export async function restoreProjectBackup(
  projectId: string,
  backupId: string,
) {
  const record = await AppDatabaseBackup.findOne({
    projectId,
    id: backupId,
    status: "ready",
  })
    .select("+checksum +object +generation")
    .lean();
  if (!record)
    throw new AppDatabaseError(
      "Recovery point not found.",
      "APP_DATABASE_BACKUP_NOT_FOUND",
      404,
    );
  if (record.object !== `database-backups/${projectId}/${backupId}.json.gz`)
    throw new AppDatabaseError("Recovery point object identity mismatch.");
  if (record.formatVersion === 2) {
    const archive = await downloadArchive(record);
    try {
      const header = await archiveHeader(archive.filename, projectId);
      return await restorePrepared(
        projectId,
        backupId,
        header,
        async (target, recoveryId) =>
          restoreArchiveRows(target, archive.filename, header, recoveryId),
      );
    } finally {
      await removeArchive(archive);
    }
  }
  const file = createStorage()
    .bucket(getProjectsBucketName())
    .file(record.object);
  const [metadata] = await file.getMetadata();
  if (Number(metadata.size) > MAX_BYTES)
    throw new AppDatabaseError("Recovery point exceeds its size limit.");
  const [bytes] = await createStorage()
    .bucket(getProjectsBucketName())
    .file(record.object, { generation: metadata.generation })
    .download();
  if (createHash("sha256").update(bytes).digest("hex") !== record.checksum)
    throw new AppDatabaseError("Recovery point checksum mismatch.");
  const data: Snapshot = JSON.parse(
    gunzipSync(bytes, { maxOutputLength: MAX_BYTES }).toString("utf8"),
  );
  if (
    data.version !== 1 ||
    data.projectId !== projectId ||
    !Array.isArray(data.definitions) ||
    data.definitions.length > MAX_MANAGED_TABLES ||
    !data.auth ||
    !data.tables
  )
    throw new AppDatabaseError("Invalid project recovery point.");
  for (const definition of data.definitions)
    if (
      !Array.isArray(data.tables[definition.name]) ||
      data.tables[definition.name].length > 10000
    )
      throw new AppDatabaseError("Invalid backup rows.");
  return restorePrepared(
    projectId,
    backupId,
    data,
    async (target, recoveryId) => restoreRows(target, data, recoveryId),
  );
}
async function restorePrepared(
  projectId: string,
  backupId: string,
  data: { definitions: any[]; projectId: string },
  restore: (target: string, recoveryId?: string) => Promise<void>,
) {
  for (let i = 0; i < data.definitions.length; i += 8)
    parseTableDefinitions(data.definitions.slice(i, i + 8));
  const current = await assertDatabaseVerified(projectId);
  const currentDefinitions = await withProjectTransaction(
    projectId,
    "owner",
    async (client) =>
      (
        await client.query(
          "SELECT definition FROM bump_internal.tables ORDER BY name",
        )
      ).rows.map((row) => row.definition),
    undefined,
    true,
  );
  assertPreservedTableRelationships(currentDefinitions, data.definitions);
  for (const definition of data.definitions) {
    const table = current.tables.find(
      (table) => table.name === definition.name,
    );
    if (
      !table ||
      table.access !== definition.access ||
      canonical(table.rules) !== canonical(definition.rules) ||
      canonical(table.writable) !== canonical(definition.writable)
    )
      throw new AppDatabaseError(
        "The recovery point requires an incompatible schema.",
      );
    const live = currentDefinitions.find(
      (t: any) => t.name === definition.name,
    );
    if (
      !live ||
      definition.columns.some(
        (column: any) =>
          !live.columns.some(
            (next: any) =>
              next.name === column.name &&
              next.type === column.type &&
              next.nullable === column.nullable &&
              columnOptions.every(
                (k) => canonical(next[k]) === canonical(column[k]),
              ),
          ),
      )
    )
      throw new AppDatabaseError(
        "The recovery point's columns do not match the current schema.",
        "APP_DATABASE_RECOVERY_INCOMPATIBLE",
        409,
      );
  }
  const stageId = randomBytes(12).toString("hex"),
    stage = projectNames(stageId);
  let marked = false,
    fenced = false;
  const previous = await AppDatabaseBinding.findOne({ projectId }).lean();
  try {
    await provisionProjectDatabase(stageId);
    await withProjectTransaction(stageId, "owner", async (client) => {
      await client.query(
        "CREATE TABLE bump_internal.restore_stage(parent text NOT NULL,backup text NOT NULL)",
      );
      await client.query(
        "INSERT INTO bump_internal.restore_stage(parent,backup) VALUES($1,$2)",
        [projectId, backupId],
      );
    });
    marked = true;
    const batches = recoveryMigrationBatches(currentDefinitions);
    for (const [i, batch] of batches.entries()) {
      const definitions = parseTableDefinitions(batch);
      const actor = `restore:${projectId}:${backupId}`;
      const expectations = definitions
        .flatMap((table) => [
          {
            table: table.name,
            actor: "owner" as const,
            action: "select" as const,
            allowed: expectedAccess(table, "owner", "select") ?? false,
          },
          {
            table: table.name,
            actor: "other_member" as const,
            action: "select" as const,
            allowed: expectedAccess(table, "other_member", "select") ?? false,
          },
          {
            table: table.name,
            actor: "anonymous" as const,
            action: "select" as const,
            allowed: expectedAccess(table, "anonymous", "select") ?? false,
          },
          ...(!table.viewOf
            ? [
                {
                  table: table.name,
                  actor: "other_member" as const,
                  action: "update" as const,
                  allowed: false,
                },
              ]
            : []),
        ])
        .map((e) => ({
          ...e,
          ...(definitions.find((t) => t.name === e.table)?.rules
            ? {
                scenario:
                  "Recovery staging copies the already validated snapshot contract; this is not an observed app access scenario.",
              }
            : {}),
        }));
      const plan = planDatabaseAccess(
        stageId,
        actor,
        definitions,
        await getDatabaseSchema(stageId),
        {
          expectedRevision: i,
          purpose:
            "Rebuild the verified current database contract in disposable staging to test historical data compatibility; live access is unchanged.",
          expectations,
        },
      );
      await applyDatabaseMigration(stageId, definitions, i, {
        planId: plan.planId,
        actor,
      });
    }
    await restore(stageId);
    await assertDatabaseVerified(stageId);
    await assertAccountRecoveryCompatible(
      projectId,
      stageId,
      currentDefinitions,
      data.definitions,
    );
    if ((await getDatabaseSchema(projectId)).revision !== current.revision)
      throw new AppDatabaseError(
        "The schema changed during recovery preflight. Retry with the current schema.",
        "APP_DATABASE_REVISION_CHANGED",
        409,
      );
    const recoveryId = randomUUID();
    const locked = await AppAuthStorage.findOneAndUpdate(
      {
        projectId,
        storage: "postgres",
        migrating: false,
        leases: { $not: { $elemMatch: { expiresAt: { $gt: new Date() } } } },
      },
      {
        $set: {
          migrating: true,
          recoveryId,
          recoveryUntil: new Date(Date.now() + 30 * 60_000),
          recoveryPreviousPaused: previous?.status === "paused",
          recoveryBackupId: backupId,
        },
      },
    );
    if (!locked)
      throw new AppDatabaseError(
        "Account requests are active. Retry restore shortly.",
        "APP_AUTH_BUSY",
        409,
      );
    fenced = true;
    await pauseBackend(projectId, true, true);
    // The exclusive pause drained admitted SQL before the safety snapshot. No
    // successful write can fall between that snapshot and the replacement.
    const safety = await createProjectBackup(projectId);
    await AppAuthStorage.updateOne(
      { projectId, recoveryId },
      { $set: { recoverySafetyBackupId: safety.id } },
    );
    // Fence Mongo invocation caches/queued jobs before the live PG commit. A
    // failure still invalidates old capabilities, which is safe and deliberate.
    await AppDatabaseBinding.updateOne(
      { projectId },
      { $inc: { authEpoch: 1 } },
    );
    await restore(projectId, recoveryId);
    return { restored: true, safetyBackupId: safety.id, sessionsRevoked: true };
  } finally {
    if (fenced) {
      await pauseBackend(projectId, previous?.status === "paused", true);
      await AppAuthStorage.updateOne(
        { projectId },
        {
          $set: { migrating: false },
          $unset: {
            recoveryId: 1,
            recoveryUntil: 1,
            recoveryPreviousPaused: 1,
            recoveryBackupId: 1,
            recoverySafetyBackupId: 1,
            reconcileOwner: 1,
          },
        },
      );
    }
    if (marked) {
      const marker = await withProjectTransaction(stageId, "owner", (client) =>
        client.query("SELECT parent,backup FROM bump_internal.restore_stage"),
      );
      if (
        marker.rows.length !== 1 ||
        marker.rows[0].parent !== projectId ||
        marker.rows[0].backup !== backupId ||
        stageId === projectId ||
        (await AppDatabaseBinding.exists({ projectId: stageId }))
      )
        throw new Error("Restore staging cleanup identity mismatch.");
      await closeProjectDatabasePools(stageId);
      const control = await createDatabaseControlClient();
      await control.connect();
      try {
        await control.query(`DROP DATABASE ${q(stage.database)} WITH (FORCE)`);
        for (const role of [
          stage.runtime,
          stage.manager,
          stage.auth,
          stage.owner,
        ])
          await control.query(`DROP ROLE ${q(role)}`);
      } finally {
        await control.end();
      }
    }
  }
}
export async function recoveryStatus(projectId: string) {
  const state = await AppAuthStorage.findOne({ projectId }).lean();
  return {
    inProgress: Boolean(state?.migrating && state?.recoveryId),
    canReconcile: Boolean(
      state?.migrating && state?.recoveryId && state.recoveryUntil < new Date(),
    ),
    backupId: state?.recoveryBackupId ?? null,
    safetyBackupId: state?.recoverySafetyBackupId ?? null,
    leaseUntil: state?.recoveryUntil ?? null,
  };
}
/** Explicitly inspect an expired recovery. Never rerun a possibly committed replacement. */
export async function reconcileProjectRecovery(projectId: string) {
  const owner = randomUUID(),
    state = await AppAuthStorage.findOneAndUpdate(
      {
        projectId,
        storage: "postgres",
        migrating: true,
        recoveryId: { $type: "string" },
        recoveryUntil: { $lt: new Date() },
      },
      {
        $set: {
          reconcileOwner: owner,
          recoveryUntil: new Date(Date.now() + 60_000),
        },
      },
      { returnDocument: "after" },
    ).lean();
  if (!state)
    throw new AppDatabaseError(
      "No expired recovery is available. An active worker must finish or reach its deadline.",
      "APP_DATABASE_BUSY",
      409,
    );
  try {
    const marker = await withProjectTransaction(projectId, "owner", (client) =>
      client.query("SELECT result FROM bump_internal.operations WHERE id=$1", [
        `recovery:${state.recoveryId}`,
      ]),
    );
    const committed =
      marker.rows[0]?.result?.committed === true &&
      marker.rows[0]?.result?.projectId === projectId;
    await assertDatabaseVerified(projectId);
    await AppDatabaseBinding.updateOne(
      { projectId },
      { $inc: { authEpoch: 1 } },
    );
    await pauseBackend(projectId, Boolean(state.recoveryPreviousPaused), true);
    await AppAuthStorage.updateOne(
      { projectId, reconcileOwner: owner },
      {
        $set: { migrating: false },
        $unset: {
          recoveryId: 1,
          recoveryUntil: 1,
          recoveryPreviousPaused: 1,
          recoveryBackupId: 1,
          recoverySafetyBackupId: 1,
          reconcileOwner: 1,
        },
      },
    );
    return {
      reconciled: true,
      replacementCommitted: committed,
      backupId: state.recoveryBackupId,
      safetyBackupId: state.recoverySafetyBackupId ?? null,
      sessionsMustReauthenticate: true,
    };
  } catch (error) {
    await AppAuthStorage.updateOne(
      { projectId, reconcileOwner: owner },
      { $set: { recoveryUntil: new Date() }, $unset: { reconcileOwner: 1 } },
    );
    throw error;
  }
}
