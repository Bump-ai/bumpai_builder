import { AppBackendMetric, AppDatabaseBinding } from "../../models/AppDatabase.mongoose.js";
import { withProjectTransaction } from "./postgres.js";
import { databaseOnlineHours } from "./uptime.js";
const pending = new Set<Promise<unknown>>();
export async function recordBackendMetric(
  projectId: string,
  kind: "sql" | "runtime" | "function" | "job",
  durationMs: number,
  failed = false,
) {
  if (pending.size >= 64) return;
  const bucket = new Date(Math.floor(Date.now() / 60000) * 60000);
  // Telemetry is deliberately not authoritative for the request outcome.
  const write = AppBackendMetric.updateOne(
    { projectId, bucket, kind },
    {
      $inc: {
        count: 1,
        errorCount: failed ? 1 : 0,
        durationMs: Math.max(0, Math.round(durationMs)),
      },
      $max: { maxDurationMs: Math.max(0, Math.round(durationMs)) },
      $setOnInsert: { expiresAt: new Date(bucket.getTime() + 30 * 86400000) },
    },
    { upsert: true },
  ).exec();
  pending.add(write);
  try {
    await write;
  } catch {
    /* Never expose parameters or fail a successful request on a metrics outage. */
  } finally {
    pending.delete(write);
  }
}
export async function flushBackendMetrics() {
  await Promise.allSettled([...pending]);
}
export async function backendMetrics(projectId: string, days = 7) {
  if (![1, 7, 30].includes(days)) throw new Error("Choose 1, 7 or 30 days.");
  const end = new Date();
  const start = new Date(end.getTime() - days * 86400000);
  const rows = await AppBackendMetric.aggregate([
    { $match: { projectId, bucket: { $gte: start } } },
    {
      $group: {
        _id: {
          day: {
            $dateToString: {
              date: "$bucket",
              format: "%Y-%m-%d",
              timezone: "UTC",
            },
          },
          kind: "$kind",
        },
        count: { $sum: "$count" },
        errors: { $sum: "$errorCount" },
        durationMs: { $sum: "$durationMs" },
        maxDurationMs: { $max: "$maxDurationMs" },
      },
    },
    { $sort: { "_id.day": 1 } },
  ]);
  const hasDatabase = await AppDatabaseBinding.exists({projectId, status: {$in: ["ready", "paused"]}});
  return {
    days,
    timeZone: "UTC",
    databaseHours: hasDatabase ? await withProjectTransaction(projectId, "owner", (client) => databaseOnlineHours(client, start, end), undefined, true) : null,
    measured: rows.length > 0,
    series: rows.map((row) => ({
      date: row._id.day,
      kind: row._id.kind,
      count: row.count,
      errors: row.errors,
      durationMs: row.durationMs,
      maxDurationMs: row.maxDurationMs,
    })),
    totals: rows.reduce(
      (total, row) => ({
        count: total.count + row.count,
        errors: total.errors + row.errors,
        durationMs: total.durationMs + row.durationMs,
      }),
      { count: 0, errors: 0, durationMs: 0 },
    ),
  };
}
