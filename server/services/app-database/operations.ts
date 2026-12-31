import { createHash, randomUUID } from "node:crypto";
import type { Response } from "express";
import { pipeline } from "node:stream/promises";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { preparePortability, encryptPortability } from "./portability.js";
import { AppBackendOperation } from "../../models/AppBackendOperation.mongoose.js";
import { AppDatabaseBinding } from "../../models/AppDatabase.mongoose.js";
import { AppFunctionSlot } from "../../models/AppFunction.mongoose.js";
import { AppDatabaseError, databaseConfig } from "./config.js";
import { createProjectBackup, restoreProjectBackup } from "./backups.js";
import { createArchive, uploadArchive, removeArchive } from "./archive.js";
import { createStorage } from "../../local/storage.js";
import { getProjectsBucketName } from "../../utils/runtimeStorageConfig.js";
import ProjectMetadata from "../../models/ProjectMetadata.mongoose.js";
import { checkProjectAccess } from "../../utils/workspaceUtils.js";
import { createFilteredCsv } from "./csv-export.js";
import { gridPlan } from "./grid.js";
import { getDatabaseSchema } from "./schema.js";
export async function queueBackendOperation(
  projectId: string,
  actor: string,
  input: any,
  allowPortability = false,
) {
  if (
    !input ||
    Object.keys(input).some(
      (key) =>
        ![
          "id",
          "kind",
          "backupId",
          "expectedRevision",
          "confirmed",
          "passphrase",
          "table",
          "query",
        ].includes(key),
    ) ||
    !["backup", "restore", "export", "portability", "csv"].includes(
      input.kind,
    ) ||
    !/^[a-f0-9-]{36}$/.test(input.id)
  )
    throw new AppDatabaseError("Choose a supported operation and UUID.");
  if (
    input.kind === "portability" &&
    (!allowPortability || input.confirmed !== true)
  )
    throw new AppDatabaseError(
      "Only the project owner can request a reviewed full account export.",
      "APP_DATABASE_FORBIDDEN",
      403,
    );
  if (input.kind !== "portability" && input.passphrase !== undefined)
    throw new AppDatabaseError(
      "A passphrase is used only for the private portability export.",
    );
  const binding = await AppDatabaseBinding.findOne({
    projectId,
    environment: databaseConfig().environment,
    status: { $in: ["ready", "paused"] },
  }).lean();
  if (!binding) throw new AppDatabaseError("Set up this backend first.");
  if (input.kind === "csv") {
    const table = (await getDatabaseSchema(projectId)).tables.find(
      (table) => table.name === input.table,
    );
    if (!table) throw new AppDatabaseError("Choose a managed table.");
    gridPlan(table, input.query ?? {});
  } else if (input.table !== undefined || input.query !== undefined)
    throw new AppDatabaseError(
      "Table controls apply only to a filtered CSV export.",
    );
  if (
    input.kind === "restore" &&
    (input.confirmed !== true ||
      !/^[a-f0-9-]{36}$/.test(input.backupId) ||
      !Number.isInteger(input.expectedRevision))
  )
    throw new AppDatabaseError(
      "Review the recovery point and current schema revision before restoring.",
    );
  const requestHash = createHash("sha256")
    .update(
      JSON.stringify({
        kind: input.kind,
        backupId: input.backupId,
        expectedRevision: input.expectedRevision,
        authEpoch: binding.authEpoch,
        table: input.table,
        query: input.query,
      }),
    )
    .digest("hex");
  await AppBackendOperation.init();
  const existing = await AppBackendOperation.findOne({ id: input.id })
    .select("+actor +requestHash")
    .lean();
  if (existing) {
    if (
      existing.projectId !== projectId ||
      existing.actor !== actor ||
      existing.requestHash !== requestHash
    )
      throw new AppDatabaseError(
        "Operation identity already used with different input.",
        "APP_DATABASE_CONFLICT",
        409,
      );
    return safe(existing);
  }
  if (
    (await AppBackendOperation.countDocuments({
      projectId,
      status: { $in: ["queued", "running"] },
    })) >= 10
  )
    throw new AppDatabaseError(
      "This project has ten pending operations. Wait for one to finish.",
      "APP_DATABASE_BUSY",
      429,
    );
  const portability =
    input.kind === "portability"
      ? await preparePortability(projectId, input.passphrase)
      : undefined;
  for (let quotaSlot = 0; quotaSlot < 10; quotaSlot++)
    try {
      await AppBackendOperation.create({
        quotaSlot,
        projectId,
        environment: databaseConfig().environment,
        id: input.id,
        actor,
        requestHash,
        input: {
          backupId: input.backupId,
          expectedRevision: input.expectedRevision,
          authEpoch: binding.authEpoch,
          portability,
          table: input.table,
          query: input.query,
        },
        kind: input.kind,
        status: "queued",
        phase: "Waiting for a worker",
      });
      return backendOperation(projectId, input.id);
    } catch (error: any) {
      if (error.code !== 11000) throw error;
      const prior = await AppBackendOperation.findOne({
        projectId,
        id: input.id,
        actor,
        requestHash,
      }).lean();
      if (prior) return safe(prior);
      if (await AppBackendOperation.exists({ id: input.id }))
        throw new AppDatabaseError(
          "Operation identity already used with different input.",
          "APP_DATABASE_CONFLICT",
          409,
        );
    }
  throw new AppDatabaseError(
    "This project has ten pending operations. Wait for one to finish.",
    "APP_DATABASE_BUSY",
    429,
  );
}
function safe(row: any) {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    phase: row.phase,
    result: row.result,
    errorCode: row.errorCode,
    sizeBytes: row.sizeBytes,
    downloadReady:
      ["export", "portability", "csv"].includes(row.kind) &&
      row.status === "succeeded" &&
      row.downloadExpiresAt > new Date(),
    downloadExpiresAt: row.downloadExpiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
export async function backendOperation(projectId: string, id: string) {
  const row = await AppBackendOperation.findOne({ projectId, id }).lean();
  if (!row)
    throw new AppDatabaseError(
      "Operation not found.",
      "APP_DATABASE_OPERATION_NOT_FOUND",
      404,
    );
  return safe(row);
}
export async function listBackendOperations(projectId: string) {
  return (
    await AppBackendOperation.find({ projectId })
      .sort({ createdAt: -1 })
      .limit(30)
      .lean()
  ).map(safe);
}
export async function executeBackendOperation() {
  // An upload can finish just before its worker dies, before the object name is
  // committed to Mongo. The object key is deterministic, so reclaim it after
  // the worker has reached a terminal state. Never sweep a live lease.
  const abandoned = await AppBackendOperation.findOne({
    environment: databaseConfig().environment,
    status: { $in: ["failed", "interrupted"] },
    artifactsCleanedAt: { $exists: false },
  }).lean();
  if (abandoned) {
    const object =
      abandoned.kind === "portability"
        ? `database-portability/${abandoned.projectId}/${abandoned.id}.bumpdb`
        : abandoned.kind === "csv" || abandoned.kind === "export"
          ? `database-exports/${abandoned.projectId}/${abandoned.id}.${abandoned.kind === "csv" ? "csv" : "jsonl"}.gz`
          : null;
    if (object)
      await createStorage()
        .bucket(getProjectsBucketName())
        .file(object)
        .delete({ ignoreNotFound: true });
    await AppBackendOperation.updateOne(
      { _id: abandoned._id, status: { $in: ["failed", "interrupted"] } },
      {
        $set: {
          artifactsCleanedAt: new Date(),
          historyExpiresAt: new Date(Date.now() + 30 * 24 * 3600_000),
        },
        $unset: { object: 1, generation: 1, checksum: 1 },
      },
    );
  }
  const expired = await AppBackendOperation.findOne({
    environment: databaseConfig().environment,
    downloadExpiresAt: { $lt: new Date() },
    object: { $exists: true },
  })
    .select("+object")
    .lean();
  if (expired) {
    if (
      ![
        `database-exports/${expired.projectId}/${expired.id}.jsonl.gz`,
        `database-portability/${expired.projectId}/${expired.id}.bumpdb`,
        `database-exports/${expired.projectId}/${expired.id}.csv.gz`,
      ].includes(expired.object)
    )
      throw new Error("Export cleanup identity mismatch.");
    await createStorage()
      .bucket(getProjectsBucketName())
      .file(expired.object)
      .delete({ ignoreNotFound: true });
    await AppBackendOperation.updateOne(
      { _id: expired._id },
      {
        $set: { historyExpiresAt: new Date(Date.now() + 30 * 24 * 3600_000) },
        $unset: { object: 1, generation: 1, checksum: 1 },
      },
    );
  }
  await AppBackendOperation.updateMany(
    {
      environment: databaseConfig().environment,
      status: "running",
      leaseUntil: { $lt: new Date() },
    },
    {
      $set: {
        status: "interrupted",
        phase: "Worker interrupted; inspect recovery state before retrying",
        errorCode: "APP_DATABASE_OPERATION_INTERRUPTED",
      },
      $unset: { quotaSlot: 1, "input.portability": 1 },
    },
  );
  // One heavy operation/environment and one/project across replicas. A worker never
  // retries an uncertain restore: an interrupted transaction needs explicit review.
  const owner = randomUUID(),
    until = new Date(Date.now() + 30 * 60_000),
    slotKey = `backend-operations:${databaseConfig().environment}`;
  await AppFunctionSlot.init();
  let reserved = false;
  try {
    reserved = Boolean(
      await AppFunctionSlot.findOneAndUpdate(
        { key: slotKey, until: { $lte: new Date() } },
        { $set: { owner, until } },
        { upsert: true, returnDocument: "after" },
      ).lean(),
    );
  } catch (error: any) {
    if (error.code !== 11000) throw error;
  }
  if (!reserved) return false;
  let row: any;
  try {
    row = await AppBackendOperation.findOneAndUpdate(
      {
        environment: databaseConfig().environment,
        status: "queued",
        $or: [
          { nextAttemptAt: { $exists: false } },
          { nextAttemptAt: { $lte: new Date() } },
        ],
      },
      {
        $set: {
          status: "running",
          leaseOwner: owner,
          leaseUntil: until,
          phase: "Checking backend state",
        },
      },
      { sort: { createdAt: 1 }, returnDocument: "after" },
    )
      .select("+input +actor")
      .lean();
    if (!row) return false;
    const project = await ProjectMetadata.findById(row.projectId).lean(),
      access = await checkProjectAccess(project, row.actor);
    if (
      !project ||
      project.status === "deleted" ||
      !access.hasAccess ||
      !["owner", "admin"].includes(access.role) ||
      (row.kind === "portability" && access.role !== "owner")
    )
      throw new AppDatabaseError(
        "Creator access changed after this operation was queued.",
        "APP_DATABASE_FORBIDDEN",
        403,
      );
    const binding = await AppDatabaseBinding.findOne({
      projectId: row.projectId,
      environment: row.environment,
      status: { $in: ["ready", "paused"] },
    }).lean();
    if (!binding || binding.authEpoch !== row.input.authEpoch)
      throw new AppDatabaseError(
        "Backend changed after this operation was queued.",
        "APP_DATABASE_OPERATION_STALE",
        409,
      );
    let result: any;
    if (row.kind === "backup") {
      await phase(row.id, owner, "Streaming a consistent recovery point");
      result = await createProjectBackup(row.projectId);
    } else if (row.kind === "restore") {
      const { getDatabaseSchema } = await import("./schema.js");
      if (
        (await getDatabaseSchema(row.projectId)).revision !==
        row.input.expectedRevision
      )
        throw new AppDatabaseError(
          "Schema changed after restore review.",
          "APP_DATABASE_OPERATION_STALE",
          409,
        );
      await phase(
        row.id,
        owner,
        "Validating staged recovery and creating a safety point",
      );
      result = await restoreProjectBackup(row.projectId, row.input.backupId);
    } else {
      await phase(
        row.id,
        owner,
        row.kind === "portability"
          ? "Streaming protected account archive for encryption"
          : row.kind === "csv"
            ? "Streaming matching rows and selected columns to CSV"
            : "Streaming schema and application records; credentials excluded",
      );
      const archive =
        row.kind === "csv"
          ? await createFilteredCsv(
              row.projectId,
              row.input.table,
              row.input.query ?? {},
            )
          : await createArchive(row.projectId, row.kind === "portability");
      try {
        let object = `database-exports/${row.projectId}/${row.id}.${row.kind === "csv" ? "csv" : "jsonl"}.gz`,
          generation: string;
        if (row.kind === "portability") {
          await phase(row.id, owner, "Encrypting the private account archive");
          const filename = path.join(archive.directory, "portability.bumpdb");
          await encryptPortability(
            row.projectId,
            archive.filename,
            filename,
            row.input.portability,
          );
          object = `database-portability/${row.projectId}/${row.id}.bumpdb`;
          const file = createStorage()
            .bucket(getProjectsBucketName())
            .file(object);
          await pipeline(
            createReadStream(filename),
            file.createWriteStream({
              resumable: false,
              contentType: "application/octet-stream",
              metadata: { cacheControl: "private, no-store" },
              preconditionOpts: { ifGenerationMatch: 0 },
            }),
            { signal: AbortSignal.timeout(120_000) },
          );
          generation = String((await file.getMetadata())[0].generation);
          archive.sizeBytes = (await stat(filename)).size;
        } else
          generation = await uploadArchive(
            archive,
            object,
            row.kind === "csv" ? "csv-v1" : "bump-jsonl-v2",
          );
        const uploaded = await AppBackendOperation.updateOne(
          {
            id: row.id,
            leaseOwner: owner,
            status: "running",
            leaseUntil: { $gt: new Date() },
          },
          {
            $set: {
              object,
              generation,
              checksum: archive.checksum,
              sizeBytes: archive.sizeBytes,
              downloadExpiresAt: new Date(Date.now() + 3600_000),
            },
          },
        );
        if (uploaded.matchedCount !== 1)
          throw new AppDatabaseError(
            "Operation lease expired before export completion.",
            "APP_DATABASE_OPERATION_INTERRUPTED",
            409,
          );
        result = {
          format:
            row.kind === "portability"
              ? "bumpdb-v1+aes-256-gcm"
              : row.kind === "csv"
                ? "text/csv+gzip"
                : "bump-jsonl-v2+gzip",
          ...("rowCount" in archive ? { rowCount: archive.rowCount } : {}),
          revision: archive.header.revision,
          accountsIncluded: row.kind === "portability",
        };
      } finally {
        await removeArchive(archive);
      }
    }
    const completed = await AppBackendOperation.updateOne(
      {
        id: row.id,
        leaseOwner: owner,
        status: "running",
        leaseUntil: { $gt: new Date() },
      },
      {
        $set: {
          status: "succeeded",
          phase: "Complete",
          result,
          ...(row.kind === "backup" || row.kind === "restore"
            ? { historyExpiresAt: new Date(Date.now() + 30 * 24 * 3600_000) }
            : {}),
        },
        $unset: {
          leaseOwner: 1,
          leaseUntil: 1,
          quotaSlot: 1,
          "input.portability": 1,
        },
      },
    );
    if (completed.matchedCount !== 1)
      throw new AppDatabaseError(
        "Operation lease expired before completion.",
        "APP_DATABASE_OPERATION_INTERRUPTED",
        409,
      );
    return true;
  } catch (error) {
    if (
      row &&
      error instanceof AppDatabaseError &&
      error.code === "APP_DATABASE_ARCHIVE_BUSY" &&
      (row.deferredCount ?? 0) < 6
    ) {
      await AppBackendOperation.updateOne(
        { id: row.id, leaseOwner: owner },
        {
          $set: {
            status: "queued",
            phase: "Waiting for archive capacity",
            nextAttemptAt: new Date(Date.now() + 30_000),
          },
          $inc: { deferredCount: 1 },
          $unset: { leaseOwner: 1, leaseUntil: 1 },
        },
      );
      return true;
    }
    if (row)
      await AppBackendOperation.updateOne(
        { id: row.id, leaseOwner: owner, status: "running" },
        {
          $set: {
            status: "failed",
            phase: "Operation failed; existing history is preserved",
            errorCode:
              error instanceof AppDatabaseError
                ? error.code
                : "APP_DATABASE_OPERATION_FAILED",
          },
          $unset: {
            leaseOwner: 1,
            leaseUntil: 1,
            quotaSlot: 1,
            "input.portability": 1,
          },
        },
      );
    return Boolean(row);
  } finally {
    await AppFunctionSlot.updateOne(
      { key: slotKey, owner },
      { $set: { until: new Date(0) } },
    );
  }
}
async function phase(id: string, owner: string, value: string) {
  await AppBackendOperation.updateOne(
    { id, leaseOwner: owner, status: "running" },
    { $set: { phase: value } },
  );
}
export async function downloadBackendExport(
  projectId: string,
  id: string,
  res: Response,
  allowPortability = false,
) {
  const row = await AppBackendOperation.findOne({
    projectId,
    id,
    kind: {
      $in: allowPortability
        ? ["export", "portability", "csv"]
        : ["export", "csv"],
    },
    status: "succeeded",
    downloadExpiresAt: { $gt: new Date() },
  })
    .select("+object +generation")
    .lean();
  const portability = row?.kind === "portability",
    expected = portability
      ? `database-portability/${projectId}/${id}.bumpdb`
      : `database-exports/${projectId}/${id}.${row?.kind === "csv" ? "csv" : "jsonl"}.gz`;
  if (!row || row.object !== expected)
    throw new AppDatabaseError(
      "This export is unavailable or expired.",
      "APP_DATABASE_EXPORT_EXPIRED",
      404,
    );
  res.setHeader(
    "Content-Type",
    portability ? "application/octet-stream" : "application/gzip",
  );
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="bump-${portability ? "portability" : "data"}-${id}.${portability ? "bumpdb" : row.kind === "csv" ? "csv.gz" : "jsonl.gz"}"`,
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  await pipeline(
    createStorage()
      .bucket(getProjectsBucketName())
      .file(row.object, { generation: row.generation })
      .createReadStream(),
    res,
  );
}
export function startBackendOperations() {
  let running = false,
    stopped = false;
  const timer = setInterval(() => {
    if (running || stopped) return;
    running = true;
    void executeBackendOperation()
      .catch(() => console.error("[AppDatabase] Operation admission failed"))
      .finally(() => {
        running = false;
      });
  }, 2000);
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
