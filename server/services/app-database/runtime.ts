import type { PoolClient } from "pg";
import {
  AppDatabaseError,
  appIdentifier,
  projectNames,
  quoteIdentifier as q,
} from "./config.js";
import {
  boundedQuery,
  withProjectTransaction,
  enableRuntimeTransactions,
} from "./postgres.js";
import { assertDatabaseVerified } from "./schema.js";
import { compileQuery, type RuntimeQuery } from "./query.js";
import { createHash, randomUUID } from "node:crypto";
import { canonical } from "./access.js";
export type { RuntimeQuery } from "./query.js";
type Identity = { id: string; kind?: string };
type Service = { operationId: string; actor: string };
function requestedTables(input: RuntimeQuery): string[] {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    (input.include !== undefined && !Array.isArray(input.include))
  )
    throw new AppDatabaseError("Provide a supported structured query.");
  return [
    appIdentifier(input.table),
    ...(input.include || []).map((child) => appIdentifier(child?.table)),
  ];
}
async function execute(
  client: PoolClient,
  prepared: ReturnType<typeof compileQuery>,
) {
  const result = await boundedQuery(
    client,
    prepared.sql,
    prepared.params,
    100,
    262144,
    prepared.action === "select" ? 1 : 101,
  );
  const response = {
    rows: result.rows,
    rowCount:
      prepared.action === "select" ? result.rows.length : result.rowCount || 0,
  };
  if (
    prepared.expectedAffectedRows !== undefined &&
    response.rowCount !== prepared.expectedAffectedRows
  )
    throw new AppDatabaseError(
      "The record changed or is not accessible; the operation was rolled back.",
      "APP_DATABASE_CONFLICT",
      409,
    );
  if (Buffer.byteLength(JSON.stringify(response)) > 262144)
    throw new AppDatabaseError(
      "Result exceeds 256 KB. Request fewer fields/records.",
    );
  return response;
}
export async function runtimeQuery(
  projectId: string,
  input: RuntimeQuery,
  identity?: Identity,
  service?: Service,
) {
  const schema = await assertDatabaseVerified(
      projectId,
      requestedTables(input),
    ),
    prepared = compileQuery(input, schema, Boolean(service));
  if (input.action !== "select" && !identity && !service)
    throw new AppDatabaseError(
      "Sign in to change records.",
      "APP_DATABASE_SIGN_IN_REQUIRED",
      401,
    );
  const hash = createHash("sha256")
    .update(
      JSON.stringify({
        sql: prepared.sql,
        params: prepared.params,
        actor: service?.actor,
        ...(prepared.expectedAffectedRows !== undefined
          ? { expectedAffectedRows: prepared.expectedAffectedRows }
          : {}),
      }),
    )
    .digest("hex");
  return withProjectTransaction(
    projectId,
    service ? "manager" : "runtime",
    async (client) => {
      if (service) {
        if (
          (await client.query("SELECT paused FROM bump_internal.state")).rows[0]
            .paused
        )
          throw new AppDatabaseError(
            "This backend is paused.",
            "APP_DATABASE_PAUSED",
            409,
          );
        if (input.action !== "select") {
          await client.query(
            "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
            [service.operationId],
          );
          const prior = (
            await client.query(
              "SELECT request_hash,result FROM bump_internal.operations WHERE id=$1",
              [service.operationId],
            )
          ).rows[0];
          if (prior) {
            if (prior.request_hash !== hash)
              throw new AppDatabaseError(
                "This service operation identity has different input.",
                "APP_DATABASE_CONFLICT",
                409,
              );
            return prior.result as Awaited<ReturnType<typeof execute>>;
          }
        }
      }
      const response = await execute(client, prepared);
      if (service && input.action !== "select") {
        await client.query(
          "INSERT INTO bump_internal.operations(id,request_hash,actor,result) VALUES($1,$2,$3,$4)",
          [service.operationId, hash, service.actor, response],
        );
        await client.query(
          "INSERT INTO bump_internal.audit(id,actor,operation,tables,affected) VALUES($1,$2,$3,$4,$5)",
          [
            randomUUID(),
            service.actor,
            "function-service",
            [prepared.table],
            response.rowCount,
          ],
        );
      }
      return response;
    },
    identity ? { id: identity.id, kind: identity.kind || "member" } : undefined,
    input.action === "select",
  );
}
export interface RuntimeTransaction {
  action: "transaction";
  key: string;
  steps: RuntimeQuery[];
}
/** References are limited to prior single-row IDs, never arbitrary JSON paths or SQL. */
function resolveStep(
  step: RuntimeQuery,
  results: Awaited<ReturnType<typeof execute>>[],
  index: number,
): RuntimeQuery {
  const resolve = (v: unknown): unknown => {
    if (!v || typeof v !== "object" || Array.isArray(v) || !("step" in v))
      return v;
    const ref = v as { step: number; field: string };
    if (
      Object.keys(ref).some((k) => !["step", "field"].includes(k)) ||
      ref.field !== "id" ||
      !Number.isInteger(ref.step) ||
      ref.step < 0 ||
      ref.step >= index ||
      results[ref.step]?.rows.length !== 1 ||
      typeof results[ref.step].rows[0].id !== "string"
    )
      throw new AppDatabaseError(
        "References require {step: earlierIndex, field:'id'} with exactly one returned record.",
      );
    return results[ref.step].rows[0].id;
  };
  if (!step || typeof step !== "object" || Array.isArray(step))
    throw new AppDatabaseError("Provide a structured transaction step.");
  return {
    ...step,
    ...(step.values
      ? {
          values: Object.fromEntries(
            Object.entries(step.values).map(([k, v]) => [k, resolve(v)]),
          ),
        }
      : {}),
    ...(step.filters
      ? {
          filters: Object.fromEntries(
            Object.entries(step.filters).map(([k, v]) => [k, resolve(v)]),
          ),
        }
      : {}),
  };
}
export async function runtimeTransaction(
  projectId: string,
  input: RuntimeTransaction,
  identity: Identity | undefined,
  authorization: { scope: string; service?: Service },
) {
  if (
    !input ||
    input.action !== "transaction" ||
    Object.keys(input).some((k) => !["action", "key", "steps"].includes(k)) ||
    typeof input.key !== "string" ||
    !/^[a-zA-Z0-9_-]{16,80}$/.test(input.key) ||
    !Array.isArray(input.steps) ||
    input.steps.length < 1 ||
    input.steps.length > 8 ||
    Buffer.byteLength(JSON.stringify(input)) > 65536
  )
    throw new AppDatabaseError(
      "Transactions need a stable 16–80 character key and 1–8 bounded steps.",
    );
  if (!identity && !authorization.service)
    throw new AppDatabaseError(
      "Sign in to run transactions.",
      "APP_DATABASE_SIGN_IN_REQUIRED",
      401,
    );
  if (typeof authorization.scope !== "string" || !authorization.scope)
    throw new AppDatabaseError(
      "Trusted transaction authorization is required.",
    );
  const schema = await assertDatabaseVerified(projectId, [
    ...new Set(input.steps.flatMap(requestedTables)),
  ]);
  await enableRuntimeTransactions(projectId);
  const actor = authorization.service?.actor || `user:${identity!.id}`;
  const receipt = `transaction:${createHash("sha256")
    .update(
      `${projectId}:${actor}:${authorization.service?.operationId || input.key}`,
    )
    .digest("hex")}`;
  const hash = createHash("sha256")
    .update(canonical({ steps: input.steps, scope: authorization.scope }))
    .digest("hex");
  return withProjectTransaction(
    projectId,
    "owner",
    async (client) => {
      const deadline = performance.now() + 10_000;
      const state = (
        await client.query("SELECT paused,revision FROM bump_internal.state")
      ).rows[0];
      if (state.paused || state.revision !== schema.revision)
        throw new AppDatabaseError(
          "Backend state changed. Retry after inspecting the current schema.",
          "APP_DATABASE_REVISION_CHANGED",
          409,
        );
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [receipt],
      );
      const prior = (
        await client.query(
          "SELECT request_hash,result FROM bump_internal.operations WHERE id=$1",
          [receipt],
        )
      ).rows[0];
      if (prior) {
        if (
          prior.request_hash !== hash ||
          prior.result.revision !== schema.revision
        )
          throw new AppDatabaseError(
            "This transaction key was used with different input, authorization or schema.",
            "APP_DATABASE_CONFLICT",
            409,
          );
        // Do not disclose cached row bodies after membership/row visibility has changed.
        return {
          replayed: true,
          results: authorization.service
            ? prior.result.results
            : prior.result.results.map((r: any) => ({
                rows: [],
                rowCount: r.rowCount,
              })),
        };
      }
      const results: Awaited<ReturnType<typeof execute>>[] = [];
      const role = authorization.service
        ? projectNames(projectId).manager
        : projectNames(projectId).runtime;
      await client.query(`SET LOCAL ROLE ${q(role)}`);
      for (let i = 0; i < input.steps.length; i++) {
        const remaining = Math.floor(deadline - performance.now());
        if (remaining <= 0)
          throw new AppDatabaseError(
            "Transaction exceeded its ten-second database budget.",
            "APP_DATABASE_TIMEOUT",
            503,
          );
        await client.query("SELECT set_config('statement_timeout',$1,true)", [
          String(Math.min(5000, remaining)),
        ]);
        const step = resolveStep(input.steps[i], results, i);
        if (step.action !== "select" && step.expectedAffectedRows === undefined)
          throw new AppDatabaseError(
            "Each transaction mutation requires expectedAffectedRows (0 or 1).",
          );
        results.push(
          await execute(
            client,
            compileQuery(step, schema, Boolean(authorization.service)),
          ),
        );
        if (Buffer.byteLength(JSON.stringify(results)) > 262144)
          throw new AppDatabaseError("Transaction results exceed 256 KB.");
      }
      if (performance.now() >= deadline)
        throw new AppDatabaseError(
          "Transaction exceeded its ten-second database budget.",
          "APP_DATABASE_TIMEOUT",
          503,
        );
      await client.query(`SET LOCAL ROLE ${q(projectNames(projectId).owner)}`);
      await client.query(
        "INSERT INTO bump_internal.operations(id,request_hash,actor,result) VALUES($1,$2,$3,$4)",
        [receipt, hash, actor, { revision: schema.revision, results }],
      );
      await client.query(
        "INSERT INTO bump_internal.audit(id,actor,operation,tables,affected) VALUES($1,$2,$3,$4,$5)",
        [
          randomUUID(),
          actor,
          "runtime-transaction",
          [...new Set(input.steps.map((s) => s.table))],
          input.steps.reduce(
            (sum, s, i) =>
              sum + (s.action === "select" ? 0 : results[i].rowCount),
            0,
          ),
        ],
      );
      return { replayed: false, results };
    },
    identity ? { id: identity.id, kind: identity.kind || "member" } : undefined,
  );
}
