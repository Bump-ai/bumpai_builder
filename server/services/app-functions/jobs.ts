import { randomUUID } from "node:crypto";
import {
  AppJob,
  AppJobOccurrence,
  initializeJobModels,
} from "../../models/AppJob.mongoose.js";
import { AppFunction } from "../../models/AppFunction.mongoose.js";
import {
  AppDatabaseError,
  appIdentifier,
  databaseConfig,
} from "../app-database/config.js";
import { findJobBackend, requireFunctionBackend } from "./backend.js";
import { nextJobTime } from "./schedule.js";
import { invokeFunction } from "./invoke.js";
const leaseAvailable = (field: string, now: Date) => ({
  $or: [{ [field]: { $exists: false } }, { [field]: { $lte: now } }],
});
export async function configureJob(projectId: string, input: any) {
  const backend = await requireFunctionBackend(projectId);
  await initializeJobModels();
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input).some(
      (key) =>
        ![
          "name",
          "functionName",
          "schedule",
          "timeZone",
          "input",
          "enabled",
          "maxAttempts",
          "expectedRevision",
        ].includes(key),
    )
  )
    throw new AppDatabaseError(
      "Provide supported job settings and the current revision.",
    );
  const name = appIdentifier(input.name),
    functionName = appIdentifier(input.functionName),
    timeZone = input.timeZone ?? "UTC",
    nextRunAt = nextJobTime(input.schedule, timeZone);
  if (
    typeof input.enabled !== "boolean" ||
    !Number.isInteger(input.expectedRevision) ||
    input.expectedRevision < 0 ||
    Buffer.byteLength(JSON.stringify(input.input ?? null)) > 16384 ||
    !Number.isInteger(input.maxAttempts ?? 3) ||
    (input.maxAttempts ?? 3) < 1 ||
    (input.maxAttempts ?? 3) > 5
  )
    throw new AppDatabaseError(
      "Choose enabled/disabled, a valid revision, 1–5 attempts and input of at most 16 KB.",
    );
  if (
    !(await AppFunction.exists({
      projectId,
      name: functionName,
      status: "active",
      activeVersion: { $exists: true },
    }))
  )
    throw new AppDatabaseError(
      "Deploy and enable this function before scheduling it.",
    );
  const changes = {
    environment: databaseConfig().environment,
    functionName,
    schedule: input.schedule.trim(),
    timeZone,
    input: input.input ?? null,
    enabled: input.enabled,
    maxAttempts: input.maxAttempts ?? 3,
    nextRunAt,
    backendEpoch: backend.kind === "supabase" ? backend.authEpoch : null,
  };
  const current = await AppJob.findOne({ projectId, name }).lean();
  if (current) {
    const updated = await AppJob.findOneAndUpdate(
      { projectId, name, revision: input.expectedRevision },
      { $set: changes, $inc: { revision: 1 } },
      { returnDocument: "after" },
    ).lean();
    if (!updated)
      throw new AppDatabaseError(
        "Job changed. Refresh its revision.",
        "APP_JOB_REVISION_CHANGED",
        409,
      );
    return safeJob(updated);
  }
  if (input.expectedRevision !== 0)
    throw new AppDatabaseError("A new job starts at revision zero.");
  for (let slot = 0; slot < 20; slot++)
    try {
      return safeJob(
        await AppJob.create({
          projectId,
          id: randomUUID(),
          name,
          slot,
          ...changes,
          revision: 1,
        }),
      );
    } catch (error: any) {
      if (error.code !== 11000) throw error;
      if (await AppJob.exists({ projectId, name }))
        throw new AppDatabaseError(
          "Job was created in another request. Refresh before retrying.",
          "APP_JOB_REVISION_CHANGED",
          409,
        );
    }
  throw new AppDatabaseError(
    "This project has reached its quota of 20 jobs.",
    "APP_JOB_QUOTA",
    409,
  );
}
function safeJob(job: any) {
  return {
    id: job.id,
    name: job.name,
    functionName: job.functionName,
    schedule: job.schedule,
    timeZone: job.timeZone,
    enabled: job.enabled,
    revision: job.revision,
    maxAttempts: job.maxAttempts,
    nextRunAt: job.nextRunAt,
    lastRunAt: job.lastRunAt ?? null,
    updatedAt: job.updatedAt,
  };
}
export async function listJobs(projectId: string) {
  return (await AppJob.find({ projectId }).sort({ name: 1 }).lean()).map(
    safeJob,
  );
}
export async function jobDetails(projectId: string, id: string) {
  const job = await AppJob.findOne({ projectId, id }).lean();
  if (!job)
    throw new AppDatabaseError("Job not found.", "APP_JOB_NOT_FOUND", 404);
  const occurrences = await AppJobOccurrence.find({ projectId, jobId: id })
    .select(
      "id scheduledAt status attempts maxAttempts nextAttemptAt invocationId errorCode durationMs version createdAt manual -_id",
    )
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
  return { ...safeJob(job), occurrences };
}
export async function toggleJob(projectId: string, id: string, input: any) {
  if (
    !input ||
    Object.keys(input).some(
      (key) => !["enabled", "expectedRevision"].includes(key),
    ) ||
    typeof input.enabled !== "boolean" ||
    !Number.isInteger(input.expectedRevision)
  )
    throw new AppDatabaseError(
      "Choose enabled/disabled and the current revision.",
    );
  const job = await AppJob.findOne({ projectId, id }).lean();
  if (!job)
    throw new AppDatabaseError("Job not found.", "APP_JOB_NOT_FOUND", 404);
  const changed = await AppJob.findOneAndUpdate(
    { projectId, id, revision: input.expectedRevision },
    {
      $set: {
        enabled: input.enabled,
        nextRunAt: nextJobTime(job.schedule, job.timeZone),
      },
      $inc: { revision: 1 },
    },
    { returnDocument: "after" },
  ).lean();
  if (!changed)
    throw new AppDatabaseError(
      "Job changed. Refresh before retrying.",
      "APP_JOB_REVISION_CHANGED",
      409,
    );
  return safeJob(changed);
}
export async function runJobNow(
  projectId: string,
  id: string,
  operationId: string,
) {
  const binding = await requireFunctionBackend(projectId);
  if (!/^[a-f0-9-]{36}$/.test(operationId))
    throw new AppDatabaseError("Provide a run UUID.");
  const job = await AppJob.findOne({ projectId, id }).select("+input").lean();
  if (!job)
    throw new AppDatabaseError("Job not found.", "APP_JOB_NOT_FOUND", 404);
  if ((job.backendEpoch ?? null) !== (binding.kind === "supabase" ? binding.authEpoch : null)) {
    throw new AppDatabaseError("Update this job for the project's current backend.", "APP_JOB_BACKEND_CHANGED", 409);
  }
  const fn = await AppFunction.findOne({
    projectId,
    name: job.functionName,
    status: "active",
  }).lean();
  if (!fn?.activeVersion)
    throw new AppDatabaseError("This function is unavailable.");
  const record = {
    authEpoch: binding.authEpoch,
    environment: databaseConfig().environment,
    projectId,
    id: operationId,
    jobId: id,
    jobRevision: job.revision,
    functionName: job.functionName,
    version: fn.activeVersion,
    input: job.input,
    scheduledAt: new Date(),
    manual: true,
    status: "queued",
    attempts: 0,
    maxAttempts: job.maxAttempts,
    nextAttemptAt: new Date(),
    expiresAt: new Date(Date.now() + 30 * 86400000),
  };
  try {
    await AppJobOccurrence.create(record);
  } catch (error: any) {
    if (error.code !== 11000) throw error;
    if (
      !(await AppJobOccurrence.exists({
        projectId,
        jobId: id,
        id: operationId,
      }))
    )
      throw new AppDatabaseError("Run identity was used for another job.");
  }
  return { id: operationId, queued: true };
}
export async function retryJobRun(projectId: string, id: string) {
  const row = await AppJobOccurrence.findOne({
    projectId,
    id,
    status: "failed",
  }).lean();
  if (!row || row.attempts >= row.maxAttempts)
    throw new AppDatabaseError(
      "This run is unavailable or has exhausted its retry budget.",
    );
  const updated = await AppJobOccurrence.updateOne(
    { projectId, id, status: "failed", attempts: row.attempts },
    { $set: { status: "retry_wait", nextAttemptAt: new Date() } },
  );
  if (updated.modifiedCount !== 1)
    throw new AppDatabaseError("Run changed. Refresh before retrying.");
  return { id, queued: true };
}
export async function deleteJob(
  projectId: string,
  id: string,
  revision: unknown,
) {
  if (!Number.isInteger(revision))
    throw new AppDatabaseError("Provide the current job revision.");
  const deleted = await AppJob.deleteOne({ projectId, id, revision });
  if (deleted.deletedCount !== 1)
    throw new AppDatabaseError(
      "Job changed or was removed. Refresh before retrying.",
      "APP_JOB_REVISION_CHANGED",
      409,
    );
  await AppJobOccurrence.updateMany(
    { projectId, jobId: id, status: { $in: ["queued", "retry_wait"] } },
    { $set: { status: "skipped", errorCode: "APP_JOB_REMOVED" } },
  );
  return { deleted: true, id };
}
/** One missed occurrence is recorded; older intervals are skipped instead of producing a catch-up storm. */
export async function dispatchOneJob(now = new Date()) {
  const owner = randomUUID();
  const job = await AppJob.findOneAndUpdate(
    {
      environment: databaseConfig().environment,
      enabled: true,
      nextRunAt: { $lte: now },
      ...leaseAvailable("dispatchUntil", now),
    },
    {
      $set: {
        dispatchOwner: owner,
        dispatchUntil: new Date(now.getTime() + 60_000),
      },
    },
    { sort: { nextRunAt: 1 }, returnDocument: "after" },
  )
    .select("+input")
    .lean();
  if (!job) return false;
  try {
    const binding = await findJobBackend(job.projectId);
    const fn = await AppFunction.findOne({
      projectId: job.projectId,
      name: job.functionName,
    }).lean();
    const skipped =
      !binding ||
      binding.status !== "ready" ||
      (job.backendEpoch ?? null) !== (binding.authEpoch < 0 ? binding.authEpoch : null) ||
      !fn?.activeVersion ||
      now.getTime() - new Date(job.nextRunAt).getTime() > 5 * 60_000;
    if (fn?.activeVersion)
      await AppJobOccurrence.updateOne(
        { jobId: job.id, scheduledAt: job.nextRunAt, manual: false },
        {
          $setOnInsert: {
            environment: databaseConfig().environment,
            projectId: job.projectId,
            authEpoch: binding?.authEpoch ?? 0,
            id: randomUUID(),
            jobRevision: job.revision,
            functionName: job.functionName,
            version: fn.activeVersion,
            input: job.input,
            status: skipped ? "skipped" : "queued",
            errorCode: skipped ? "APP_JOB_MISSED_OR_PAUSED" : undefined,
            attempts: 0,
            maxAttempts: job.maxAttempts,
            nextAttemptAt: now,
            expiresAt: new Date(now.getTime() + 30 * 86400000),
          },
        },
        { upsert: true },
      );
    await AppJob.updateOne(
      { _id: job._id, dispatchOwner: owner, revision: job.revision },
      { $set: { nextRunAt: nextJobTime(job.schedule, job.timeZone, now) } },
    );
    return true;
  } finally {
    await AppJob.updateOne(
      { _id: job._id, dispatchOwner: owner },
      { $unset: { dispatchOwner: 1, dispatchUntil: 1 } },
    );
  }
}
export async function executeOneJob(now = new Date()) {
  const owner = randomUUID();
  // A crashed worker is reclaimable only after its bounded runtime and lease have expired.
  const row = await AppJobOccurrence.findOneAndUpdate(
    {
      environment: databaseConfig().environment,
      $or: [
        {
          status: { $in: ["queued", "retry_wait"] },
          nextAttemptAt: { $lte: now },
        },
        { status: "running", leaseUntil: { $lte: now } },
      ],
    },
    {
      $set: {
        status: "running",
        leaseOwner: owner,
        leaseUntil: new Date(now.getTime() + 120_000),
      },
    },
    { sort: { nextAttemptAt: 1 }, returnDocument: "after" },
  )
    .select("+input")
    .lean();
  if (!row) return false;
  let jobLocked = false;
  const started = performance.now();
  try {
    const binding = await findJobBackend(row.projectId);
    if (
      !binding ||
      !["ready", "paused"].includes(binding.status) ||
      binding.authEpoch !== row.authEpoch
    ) {
      await AppJobOccurrence.updateOne(
        { _id: row._id, leaseOwner: owner },
        {
          $set: { status: "skipped", errorCode: "APP_JOB_BACKEND_CHANGED" },
          $unset: { leaseOwner: 1, leaseUntil: 1 },
        },
      );
      return true;
    }
    const { AppAuthStorage } =
      await import("../../models/AppDatabase.mongoose.js");
    if (
      binding.status === "paused" ||
      (await AppAuthStorage.exists({
        projectId: row.projectId,
        migrating: true,
      }))
    ) {
      // Maintenance is not an execution attempt. Preserve the retry budget while
      // moving this item aside so it cannot starve other projects in the queue.
      await AppJobOccurrence.updateOne(
        { _id: row._id, leaseOwner: owner },
        {
          $set: {
            status: "retry_wait",
            nextAttemptAt: new Date(now.getTime() + 30_000),
            errorCode: "APP_JOB_BACKEND_DEFERRED",
          },
          $unset: { leaseOwner: 1, leaseUntil: 1 },
        },
      );
      return true;
    }
    const job = await AppJob.findOneAndUpdate(
      {
        projectId: row.projectId,
        id: row.jobId,
        revision: row.jobRevision,
        ...(!row.manual ? { enabled: true } : {}),
        ...leaseAvailable("runningUntil", now),
      },
      {
        $set: {
          runningOccurrence: row.id,
          runningUntil: new Date(now.getTime() + 120_000),
        },
      },
      { returnDocument: "after" },
    ).lean();
    if (!job) {
      const live = await AppJob.findOne({
        projectId: row.projectId,
        id: row.jobId,
        revision: row.jobRevision,
        ...(!row.manual ? { enabled: true } : {}),
      }).lean();
      await AppJobOccurrence.updateOne(
        { _id: row._id, leaseOwner: owner },
        {
          $set: {
            status: live ? "retry_wait" : "skipped",
            nextAttemptAt: new Date(now.getTime() + 5000),
            errorCode: live
              ? "APP_JOB_OVERLAP_DEFERRED"
              : "APP_JOB_CHANGED_OR_DISABLED",
          },
          $unset: { leaseOwner: 1, leaseUntil: 1 },
        },
      );
      return true;
    }
    jobLocked = true;
    if (row.attempts >= row.maxAttempts) {
      await AppJobOccurrence.updateOne(
        { _id: row._id, leaseOwner: owner },
        { $set: { status: "failed", errorCode: "APP_JOB_RETRY_EXHAUSTED" } },
      );
      return true;
    }
    const invocationId = randomUUID();
    await AppJobOccurrence.updateOne(
      { _id: row._id, leaseOwner: owner },
      { $inc: { attempts: 1 }, $set: { invocationId } },
    );
    await invokeFunction(
      row.projectId,
      row.functionName,
      row.input,
      invocationId,
      {
        kind: "job",
        jobId: row.jobId,
        jobRevision: row.jobRevision,
        manual: row.manual,
        operationPrefix: row.id,
        authEpoch: row.authEpoch,
      },
      row.version,
    );
    await AppJobOccurrence.updateOne(
      { _id: row._id, leaseOwner: owner },
      {
        $set: {
          status: "succeeded",
          durationMs: Math.round(performance.now() - started),
        },
        $unset: { leaseOwner: 1, leaseUntil: 1, errorCode: 1 },
      },
    );
    await AppJob.updateOne(
      { _id: job._id, runningOccurrence: row.id },
      { $set: { lastRunAt: now } },
    );
    return true;
  } catch (error) {
    const code =
        error instanceof AppDatabaseError ? error.code : "APP_JOB_FAILED",
      transient = [
        "APP_FUNCTION_BUSY",
        "APP_FUNCTION_TIMEOUT",
        "APP_FUNCTION_RUNTIME_UNAVAILABLE",
        "APP_FUNCTION_BACKEND_BUSY",
        "APP_DATABASE_BUSY",
      ].includes(code);
    const latest = await AppJobOccurrence.findOne({
      _id: row._id,
      leaseOwner: owner,
    }).lean();
    if (latest)
      await AppJobOccurrence.updateOne(
        { _id: row._id, leaseOwner: owner },
        {
          $set: {
            status:
              transient && latest.attempts < latest.maxAttempts
                ? "retry_wait"
                : "failed",
            nextAttemptAt: new Date(
              now.getTime() +
                Math.min(
                  300_000,
                  15_000 * 2 ** Math.max(0, latest.attempts - 1),
                ),
            ),
            errorCode: code,
            durationMs: Math.round(performance.now() - started),
          },
          $unset: { leaseOwner: 1, leaseUntil: 1 },
        },
      );
    return true;
  } finally {
    if (jobLocked)
      await AppJob.updateOne(
        { projectId: row.projectId, id: row.jobId, runningOccurrence: row.id },
        { $unset: { runningOccurrence: 1, runningUntil: 1 } },
      );
  }
}
