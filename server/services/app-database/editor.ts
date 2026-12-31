import { createHash } from "node:crypto";
import { AppDatabaseQuery } from "../../models/AppDatabase.mongoose.js";
import { AppDatabaseError, projectNames } from "./config.js";
import { createDatabaseControlClient, executeAppSql } from "./postgres.js";
import { sqlParameters, validateAppSql } from "./sql.js";
import { recordBackendMetric } from "./metrics.js";
import { signDatabaseReview, verifyDatabaseReview } from "./reviews.js";
import { requireProjectBackend } from "./service.js";
import { getDatabaseSchema } from "./schema.js";
function queryHash(input: any) {
  const parsed = validateAppSql(input.sql, input.mode),
    parameters = sqlParameters(input.parameters);
  return createHash("sha256")
    .update(
      JSON.stringify({
        sql: parsed.sql,
        parameters,
        mode: input.mode,
        expected: input.expectedAffectedRows,
      }),
    )
    .digest("hex");
}
export async function reviewEditorQuery(
  projectId: string,
  actor: string,
  input: any,
) {
  if (
    input?.mode !== "write" ||
    !Number.isInteger(input.expectedAffectedRows) ||
    input.expectedAffectedRows < 0 ||
    input.expectedAffectedRows > 100
  )
    throw new AppDatabaseError(
      "Review a write with an expected affected count of 0–100.",
    );
  const binding = await requireProjectBackend(projectId),
    schema = await getDatabaseSchema(projectId),
    parsed = validateAppSql(input.sql, "write");
  for (const table of parsed.tables)
    if (!schema.tables.some((item) => item.name === table && !item.viewOf))
      throw new AppDatabaseError(
        "Writes must name managed application tables.",
      );
  return {
    token: signDatabaseReview(projectId, actor, "editor-write", {
      hash: queryHash(input),
      revision: schema.revision,
      authEpoch: binding.authEpoch,
    }),
    tables: parsed.tables,
    expectedAffectedRows: input.expectedAffectedRows,
    revision: schema.revision,
    expiresInSeconds: 300,
  };
}

export async function runEditorQuery(
  projectId: string,
  actor: string,
  input: any,
) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (key) =>
        ![
          "id",
          "sql",
          "parameters",
          "mode",
          "expectedAffectedRows",
          "confirmed",
          "reviewToken",
        ].includes(key),
    ) ||
    !["read", "write"].includes(input.mode) ||
    typeof input.id !== "string" ||
    !/^[a-f0-9-]{36}$/.test(input.id)
  )
    throw new AppDatabaseError("Provide a query ID, SQL and read/write mode.");
  const parsed = validateAppSql(input.sql, input.mode),
    parameters = sqlParameters(input.parameters);
  if (input.mode === "write" && input.confirmed !== true)
    throw new AppDatabaseError(
      "Review and confirm this write before running it.",
    );
  let reviewedRevision: number | undefined;
  if (input.mode === "write") {
    const review = verifyDatabaseReview(
        input.reviewToken,
        projectId,
        actor,
        "editor-write",
      ),
      binding = await requireProjectBackend(projectId);
    if (
      review.hash !== queryHash(input) ||
      review.authEpoch !== binding.authEpoch
    )
      throw new AppDatabaseError(
        "The reviewed query or backend changed. Review again.",
        "APP_DATABASE_REVIEW_REQUIRED",
        409,
      );
    reviewedRevision = review.revision;
  }
  const hash = createHash("sha256")
    .update(
      JSON.stringify({
        sql: parsed.sql,
        parameters,
        mode: input.mode,
        expected: input.expectedAffectedRows,
      }),
    )
    .digest("hex");
  await AppDatabaseQuery.init();
  try {
    await AppDatabaseQuery.create({
      projectId,
      id: input.id,
      actor,
      status: "pending",
      mode: input.mode,
      hash,
      tables: parsed.tables,
      expiresAt: new Date(Date.now() + 7 * 86400000),
    });
  } catch (error: any) {
    if (error.code === 11000)
      throw new AppDatabaseError(
        "This editor query ID was already used. Check history before running another write.",
        "APP_DATABASE_CONFLICT",
        409,
      );
    throw error;
  }
  const started = performance.now();
  const checkpoint = async () => {
    const record = await AppDatabaseQuery.findOne({
      projectId,
      id: input.id,
      actor,
    }).lean();
    if (!record || ["cancelling", "cancelled"].includes(record.status))
      throw new AppDatabaseError(
        "Query cancelled.",
        "APP_DATABASE_CANCELLED",
        409,
      );
  };
  try {
    const result = await executeAppSql(
      projectId,
      { ...input, expectedSchemaRevision: reviewedRevision },
      input.mode,
      actor,
      `editor:${actor}:${input.id}`,
      {
        start: async (client) => {
          await client.query("SELECT set_config('application_name',$1,true)", [
            `bump-editor:${input.id}`,
          ]);
          const backend = (
            await client.query(
              "SELECT pid,extract(epoch FROM backend_start)::text AS backend_start FROM pg_stat_activity WHERE pid=pg_backend_pid()",
            )
          ).rows[0];
          const updated = await AppDatabaseQuery.updateOne(
            { projectId, id: input.id, actor, status: "pending" },
            {
              $set: {
                status: "running",
                pid: backend.pid,
                backendStart: backend.backend_start,
              },
            },
          );
          if (updated.modifiedCount !== 1)
            throw new AppDatabaseError(
              "Query cancelled.",
              "APP_DATABASE_CANCELLED",
              409,
            );
          await checkpoint();
        },
        checkpoint,
      },
    );
    const durationMs = Math.round(performance.now() - started);
    await AppDatabaseQuery.updateOne(
      { projectId, id: input.id, actor },
      {
        $set: { status: "completed", rowCount: result.rowCount, durationMs },
        $unset: { pid: 1, backendStart: 1 },
      },
    );
    await recordBackendMetric(projectId, "sql", durationMs);
    return { ...result, id: input.id, durationMs };
  } catch (error: any) {
    const timedOut =
      error?.code === "57014" &&
      /statement timeout/.test(String(error?.message));
    const cancelled =
      !timedOut &&
      (error?.code === "57014" || error?.code === "APP_DATABASE_CANCELLED");
    const code = cancelled
      ? "APP_DATABASE_CANCELLED"
      : timedOut
        ? "APP_DATABASE_TIMEOUT"
        : error instanceof AppDatabaseError
          ? error.code
          : "APP_DATABASE_QUERY_FAILED";
    await AppDatabaseQuery.updateOne(
      { projectId, id: input.id, actor },
      {
        $set: {
          status: cancelled ? "cancelled" : "failed",
          durationMs: Math.round(performance.now() - started),
          errorCode: code,
        },
        $unset: { pid: 1, backendStart: 1 },
      },
    );
    await recordBackendMetric(
      projectId,
      "sql",
      performance.now() - started,
      true,
    );
    if (error instanceof AppDatabaseError) throw error;
    throw new AppDatabaseError(
      timedOut
        ? "The query reached its five-second SQL deadline. Narrow it before retrying."
        : cancelled
          ? "Query cancelled or its execution deadline was reached."
          : "The query failed. Check column names, types and record constraints.",
      code,
      timedOut ? 408 : cancelled ? 409 : 400,
    );
  }
}
export async function cancelEditorQuery(
  projectId: string,
  actor: string,
  id: string,
) {
  const record = await AppDatabaseQuery.findOneAndUpdate(
    {
      projectId,
      actor,
      id,
      mode: { $in: ["read", "write"] },
      status: { $in: ["pending", "running"] },
    },
    { $set: { status: "cancelling" } },
    { returnDocument: "before" },
  )
    .select("+pid +backendStart")
    .lean();
  if (!record) return { requested: false };
  if (!record.pid) {
    await AppDatabaseQuery.updateOne(
      { projectId, actor, id, status: "cancelling" },
      { $set: { status: "cancelled" } },
    );
    return { requested: true };
  }
  const names = projectNames(projectId),
    control = await createDatabaseControlClient();
  await control.connect();
  try {
    const identity = [
      record.pid,
      record.backendStart,
      names.database,
      names.manager,
      `bump-editor:${id}`,
    ];
    const identityWhere =
      "pid=$1 AND extract(epoch FROM backend_start)::text=$2 AND datname=$3 AND usename=$4 AND application_name=$5";
    let signalSent = false,
      targetQuery: string | undefined;
    const deadline = performance.now() + 1000;
    // pg_cancel_backend(true) acknowledges signal delivery, not completion.
    // A cursor can cross Parse/Bind/Execute between observations. Re-signal
    // only the same exact query on the same transaction identity, never a
    // later query on the pooled connection, and wait for actual completion.
    do {
      const active = (
        await control.query(
          `SELECT query FROM pg_stat_activity WHERE ${identityWhere}`,
          identity,
        )
      ).rows[0];
      if (
        !active ||
        (targetQuery !== undefined && active.query !== targetQuery)
      )
        break;
      targetQuery ??= active.query;
      const signalled = await control.query(
        `SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE ${identityWhere} AND query=$6 AND state='active'`,
        [...identity, targetQuery],
      );
      signalSent ||= signalled.rows.some(
        (row) => row.pg_cancel_backend === true,
      );
      const current = await AppDatabaseQuery.findOne({ projectId, actor, id })
        .select("status")
        .lean();
      if (!current || !["running", "cancelling"].includes(current.status))
        break;
      if (performance.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 40));
    } while (performance.now() < deadline);
    return { requested: true, signalSent };
  } finally {
    await control.end();
  }
}
export async function editorHistory(projectId: string) {
  return AppDatabaseQuery.find({ projectId })
    .select(
      "id status mode tables rowCount durationMs errorCode createdAt -_id",
    )
    .sort({ createdAt: -1 })
    .limit(25)
    .lean();
}
