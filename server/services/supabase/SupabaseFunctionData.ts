import { createHash } from "node:crypto";
import { SupabaseError } from "./policy.js";
import type { SupabaseDataSchema } from "../../../src/types/supabase-data.js";
import type { RuntimeQuery } from "../app-database/query.js";

const allowed = new Set(["table", "action", "columns", "filters", "values", "limit", "offset", "orderBy", "descending"]);
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const badQuery = () => new SupabaseError(
  "Use a scoped Supabase CRUD request. Updates and deletes require a single row ID.", "SUPABASE_FUNCTION_QUERY_INVALID", 400,
);
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function supabaseFunctionEpoch(binding: {
  _id: unknown; projectRef: string; publishableKey: string; updatedAt?: Date;
}) {
  // Native backend revisions are positive. Bind queued work to this connection.
  return -1 - createHash("sha256")
    .update(JSON.stringify([binding._id, binding.projectRef, binding.publishableKey, binding.updatedAt]))
    .digest().readUIntBE(0, 6);
}

export function supabaseFunctionRequest(schema: SupabaseDataSchema, input: unknown, service: boolean) {
  if (!record(input) || Object.keys(input).some(key => !allowed.has(key))) throw badQuery();
  const query = input as unknown as RuntimeQuery;
  const method = new Map([["select", "GET"], ["insert", "POST"], ["update", "PATCH"], ["delete", "DELETE"]]).get(query.action);
  const table = schema.tables.find(item => item.name === query.table && item.policyStatus === "verified");
  if (!method || !table || !/^[a-z][a-z0-9_]{0,62}$/.test(table.physicalName)) throw badQuery();
  const columns = new Map(table.columns.map(column => [column.name, column]));
  const params = new URLSearchParams();
  if (query.columns !== undefined) {
    if (!Array.isArray(query.columns) || !query.columns.length || query.columns.some(name => !columns.has(name))) throw badQuery();
    params.set("select", query.columns.join(","));
  }
  const filters = query.filters ?? {};
  if (!record(filters) || Object.keys(filters).length > 12) throw badQuery();
  for (const [name, value] of Object.entries(filters)) {
    if (!columns.has(name) || ["select", "limit", "offset", "order", "and", "or", "columns", "on_conflict"].includes(name) ||
      !(value === null || typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value)) ||
        (typeof value === "string" && value.length <= 2000 && !/[\x00-\x1f]/.test(value)))) throw badQuery();
    params.set(name, value === null ? "is.null" : `eq.${value}`);
  }
  if (method === "GET") {
    const { limit = 25, offset = 0, orderBy = "id", descending = false } = query;
    if (query.values !== undefined || !Number.isInteger(limit) || limit < 1 || limit > 50 ||
      !Number.isInteger(offset) || offset < 0 || offset > 10_000 || !columns.has(orderBy) ||
      typeof descending !== "boolean") throw badQuery();
    params.set("limit", String(limit));
    params.set("offset", String(offset));
    params.set("order", `${orderBy}.${descending ? "desc" : "asc"}`);
  } else {
    if (query.limit !== undefined || query.offset !== undefined || query.orderBy !== undefined ||
      query.descending !== undefined) throw badQuery();
    if (method === "POST" ? Object.keys(filters).length :
      Object.keys(filters).length !== 1 || typeof filters.id !== "string" || !uuid.test(filters.id)) throw badQuery();
  }
  let body: string | undefined;
  if (method === "POST" || method === "PATCH") {
    const values = query.values;
    if (!record(values) || !Object.keys(values).length) throw badQuery();
    for (const [name, value] of Object.entries(values)) {
      const column = columns.get(name);
      if (!column || column.generated) throw badQuery();
      if (name === "user_id" && !(service && method === "POST" && typeof value === "string" && uuid.test(value))) {
        throw badQuery();
      }
    }
    if (service && method === "POST" && table.accessMode === "private" && !values.user_id) throw badQuery();
    body = JSON.stringify(values);
    if (Buffer.byteLength(body) > 64_000) throw badQuery();
  } else if (query.values !== undefined) throw badQuery();
  return { path: `/rest/v1/${table.physicalName}?${params}`, method, body };
}

export async function querySupabaseFunction(
  connection: { url: string; key: string; token?: string },
  request: ReturnType<typeof supabaseFunctionRequest>,
) {
  const bearer = connection.token ?? (connection.key.includes(".") ? connection.key : undefined);
  const response = await fetch(connection.url + request.path, {
    method: request.method,
    body: request.body,
    headers: {
      apikey: connection.key, "Content-Type": "application/json", Prefer: "return=representation",
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    },
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    const denied = [401, 403].includes(response.status);
    throw new SupabaseError(denied ? "Supabase denied this data operation." : "Supabase could not complete the data operation.",
      denied ? "SUPABASE_FUNCTION_ACCESS_DENIED" : "SUPABASE_FUNCTION_QUERY_FAILED", denied ? 403 : 409);
  }
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 256 * 1024) {
          await reader.cancel();
          throw new SupabaseError("Choose fewer rows or columns for this function.", "SUPABASE_FUNCTION_RESULT_TOO_LARGE", 413);
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
  }
  const rows = size ? JSON.parse(Buffer.concat(chunks).toString()) : [];
  if (!Array.isArray(rows) || rows.length > 50) throw badQuery();
  return { rows, affectedRows: rows.length };
}
