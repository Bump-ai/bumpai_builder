import { GoogleAuth } from "google-auth-library";
import mongoose from "mongoose";
import { databaseConfig } from "./config.js";

const hour = 3_600_000;
const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/monitoring.read"] });
const paths = ["cpu/utilization", "memory/utilization", "disk/read_bytes_count", "disk/write_bytes_count", "disk/utilization"] as const;
type Sample = { interval?: { endTime?: string }; value?: { doubleValue?: number } };
type Series = { points?: Sample[] };
type HourlyRates = Map<number, number>;

export function readHours(series: Series[], start: number, end: number): HourlyRates {
  const result: HourlyRates = new Map();
  if (series.length !== 1) return result;
  for (const point of series[0].points ?? []) {
    const at = Date.parse(point.interval?.endTime ?? "") - hour;
    const value = point.value?.doubleValue;
    if (at >= start && at < end && at % hour === 0 && typeof value === "number" && Number.isFinite(value) && value >= 0) result.set(at, value);
  }
  return result;
}

export function historyHours(end: number, [cpu, memory, reads, writes, storage]: HourlyRates[]) {
  return Array.from({ length: 24 }, (_, index) => {
    const at = end - (24 - index) * hour;
    const read = reads.get(at), write = writes.get(at);
    return {
      at,
      cpu: cpu.has(at) ? cpu.get(at)! * 100 : null,
      memory: memory.has(at) ? memory.get(at)! * 100 : null,
      storage: storage.has(at) ? storage.get(at)! * 100 : null,
      disk: read !== undefined && write !== undefined ? read + write : null,
    };
  });
}

async function fetchHours(project: string, instance: string, end: number) {
  const start = end - 24 * hour;
  const results = await Promise.allSettled(paths.map(async (metric) => {
    const url = new URL(`https://monitoring.googleapis.com/v3/projects/${project}/timeSeries`);
    url.search = new URLSearchParams({
      filter: `resource.type="cloudsql_database" AND resource.labels.database_id="${project}:${instance}" AND metric.type="cloudsql.googleapis.com/database/${metric}"`,
      "interval.startTime": new Date(start).toISOString(),
      "interval.endTime": new Date(end).toISOString(),
      "aggregation.alignmentPeriod": "3600s",
      "aggregation.perSeriesAligner": metric.endsWith("_bytes_count") ? "ALIGN_RATE" : "ALIGN_MEAN",
      pageSize: "100",
    }).toString();
    const response = await auth.request<{ timeSeries?: Series[]; nextPageToken?: string }>({ url: url.href, timeout: 8000, retry: false });
    return readHours(response.data.nextPageToken ? [] : response.data.timeSeries ?? [], start, end);
  }));
  return {
    hours: historyHours(end, results.map(result => result.status === "fulfilled" ? result.value : new Map())),
    unavailable: results.some(result => result.status === "rejected"),
  };
}

// Reuse Main's existing environment-specific Cloud Monitoring identity. Admin
// reads the instance snapshot from the operations database.
export async function sampleInstanceHistory(now: Date) {
  const { environment } = databaseConfig();
  const project = process.env.GCP_PROJECT_ID ?? "", instance = `bumpai-${environment}-app-db`;
  if (!["dev", "prod"].includes(environment) || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) ||
      process.env.BUMP_DATABASE_INSTANCE !== `${project}:us-central1:${instance}`) return;
  const collection = mongoose.connection.collection<{ _id: string; historyRefreshAt?: Date }>("operationalSql");
  const next = new Date(+now + 5 * 60_000);
  const claimed = await collection.updateOne({ _id: environment, $or: [
    { historyRefreshAt: { $exists: false } }, { historyRefreshAt: { $lte: now } },
  ] }, { $set: { historyRefreshAt: next } });
  if (!claimed.modifiedCount) return;
  const history = await fetchHours(project, instance, Math.floor(+now / hour) * hour);
  await collection.updateOne({ _id: environment, historyRefreshAt: next }, { $set: {
    instanceHistory: { instance, region: "us-central1", sampledAt: now, ...history },
  } });
}
