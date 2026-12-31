import { randomBytes, randomUUID, createHash } from "node:crypto";
import { assertDatabaseVerified } from "./schema.js";
import {
  withProjectTransaction,
  boundedQuery,
  enableRuntimeTransactions,
} from "./postgres.js";
import {
  AppDatabaseError,
  projectNames,
  quoteIdentifier as q,
  appIdentifier,
} from "./config.js";
import { canonical } from "./access.js";
import { compileQuery, type RuntimeQuery } from "./query.js";
import { AppDatabaseBinding } from "../../models/AppDatabase.mongoose.js";
import type { AppDatabaseSchema } from "../../../src/types/app-database.js";
import {
  fixtureActor,
  scenarioKey,
  summarizeAccessReports,
  missingScenarioTests,
  type ObservedAccessCase,
} from "./access-evidence.js";
export interface AccessTestInput {
  expectedRevision: number;
  actors: string[];
  guests?: string[];
  fixtures: {
    name: string;
    table: string;
    actor: string;
    values: Record<string, unknown>;
  }[];
  cases: {
    name: string;
    scenario?: string;
    actor: string | null;
    query: RuntimeQuery;
    expected: { rowCount?: number; fixtures?: string[]; denied?: boolean };
  }[];
}
export const policyContractHash = (schema: AppDatabaseSchema) =>
  createHash("sha256")
    .update(
      canonical({
        expectations: schema.accessReview?.expectations,
        context: schema.accessReview?.context,
        tables: schema.tables.map((t) => ({
          name: t.name,
          access: t.access,
          permissions: t.permissions,
          rules: t.rules,
          writable: t.writable,
          columns: t.columns,
        })),
      }),
    )
    .digest("hex");
export interface AccessTestEvidence {
  id: string;
  created_at: unknown;
  report: { passed: boolean };
  coverage: { table: string; action: string; passed: boolean }[];
  reports: number;
  identities?: ReturnType<typeof summarizeAccessReports>["identities"];
  scenarios?: ObservedAccessCase[];
}
export async function accessTestEvidence(
  projectId: string,
  schema: AppDatabaseSchema,
): Promise<AccessTestEvidence | null> {
  return withProjectTransaction(
    projectId,
    "owner",
    async (client) => {
      if (
        !(
          await client.query(
            "SELECT to_regclass('bump_internal.access_tests') AS relation",
          )
        ).rows[0].relation
      )
        return null;
      const records = (
        await client.query(
          "SELECT id,created_at,report FROM bump_internal.access_tests WHERE revision=$1 AND contract_hash=$2 ORDER BY created_at,id LIMIT 64",
          [schema.revision, policyContractHash(schema)],
        )
      ).rows;
      if (!records.length) return null;
      return {
        ...records.at(-1),
        ...summarizeAccessReports(records),
        reports: records.length,
      };
    },
    undefined,
    true,
  );
}
export function missingAccessTests(
  schema: AppDatabaseSchema,
  evidence: Awaited<ReturnType<typeof accessTestEvidence>>,
) {
  return [
    ...schema.tables.flatMap((t) =>
      (["select", "insert", "update", "delete"] as const)
        .filter(
          (action) =>
            (
              t.permissions ?? ["select", "insert", "update", "delete"]
            ).includes(action) &&
            !evidence?.coverage.some(
              (c) => c.table === t.name && c.action === action && c.passed,
            ),
        )
        .map((action) => `${t.name}:${action}`),
    ),
    ...missingScenarioTests(schema, evidence),
  ];
}
/** Real RLS statements against synthetic records. Every fixture and case is rolled back. No auth/session journey is claimed. */
export async function testDatabaseAccess(
  projectId: string,
  input: AccessTestInput,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (
    !input ||
    Object.keys(input).some(
      (k) =>
        !["expectedRevision", "actors", "guests", "fixtures", "cases"].includes(
          k,
        ),
    ) ||
    !Array.isArray(input.actors) ||
    input.actors.length < 2 ||
    input.actors.length > 8 ||
    new Set(input.actors).size !== input.actors.length ||
    !Array.isArray(input.fixtures) ||
    input.fixtures.length < 1 ||
    input.fixtures.length > 32 ||
    !Array.isArray(input.cases) ||
    input.cases.length < 1 ||
    input.cases.length > 48 ||
    Buffer.byteLength(JSON.stringify(input)) > 65536
  )
    throw new AppDatabaseError(
      "Access tests require 2–8 synthetic actor names, 1–32 fixtures and 1–48 bounded cases.",
    );
  const schema = await assertDatabaseVerified(projectId);
  if (input.expectedRevision !== schema.revision)
    throw new AppDatabaseError(
      "Inspect the current schema before testing.",
      "APP_DATABASE_REVISION_CHANGED",
      409,
    );
  const actors = new Map(
    input.actors.map((name) => [
      appIdentifier(name),
      randomBytes(12).toString("hex"),
    ]),
  );
  const ids = new Map<string, string>(),
    fixtureTables = new Map<string, string>();
  if (
    input.guests !== undefined &&
    (!Array.isArray(input.guests) ||
      input.guests.length > 8 ||
      new Set(input.guests).size !== input.guests.length ||
      input.guests.some((name) => !actors.has(name)))
  )
    throw new AppDatabaseError(
      "Guest actor names must be distinct declared actors.",
    );
  const guests = new Set(input.guests || []);
  for (const f of input.fixtures) {
    if (
      !f ||
      Object.keys(f).some(
        (k) => !["name", "table", "actor", "values"].includes(k),
      ) ||
      ids.has(f.name) ||
      !actors.has(f.actor)
    )
      throw new AppDatabaseError(
        "Fixtures require unique names and declared synthetic owners.",
      );
    appIdentifier(f.name);
    ids.set(f.name, randomUUID());
    fixtureTables.set(f.name, f.table);
  }
  const resolve = (v: unknown): unknown => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return v;
    if (
      "fixture" in v &&
      Object.keys(v).length === 1 &&
      ids.has((v as any).fixture)
    )
      return ids.get((v as any).fixture);
    if (
      "actor" in v &&
      Object.keys(v).length === 1 &&
      actors.has((v as any).actor)
    )
      return actors.get((v as any).actor);
    throw new AppDatabaseError(
      "Non-JSON reference fields must name a declared {fixture} or {actor}. JSON columns keep their literal JSON values.",
    );
  };
  await enableRuntimeTransactions(projectId);
  const fields = (table: string, values: Record<string, unknown>) => {
    if (!values || typeof values !== "object" || Array.isArray(values))
      throw new AppDatabaseError("Provide bounded record fields.");
    return Object.fromEntries(
      Object.entries(values).map(([key, value]) => [
        key,
        schema.tables
          .find((t) => t.name === table)
          ?.columns.find((c) => c.name === key)?.type === "jsonb"
          ? value
          : resolve(value),
      ]),
    );
  };
  const rollback = new Error("rollback-only policy fixture");
  const report: {
    version: 2;
    cases: ObservedAccessCase[];
    passed: boolean;
    appJourney: string;
  } = {
    version: 2,
    cases: [],
    passed: false,
    appJourney: "not_run_by_this_tool",
  };
  try {
    await withProjectTransaction(projectId, "owner", async (client) => {
      const deadline = performance.now() + 15000;
      const budget = async () => {
        signal?.throwIfAborted();
        const remaining = Math.floor(deadline - performance.now());
        if (remaining <= 0)
          throw new AppDatabaseError(
            "Policy fixture exceeded its fifteen-second database budget.",
            "APP_DATABASE_TIMEOUT",
            503,
          );
        await client.query("SELECT set_config('statement_timeout',$1,true)", [
          String(Math.min(5000, remaining)),
        ]);
      };
      if (
        (await client.query("SELECT revision FROM bump_internal.state")).rows[0]
          .revision !== schema.revision
      )
        throw new AppDatabaseError("Schema changed before testing.");
      for (const [name, id] of actors)
        await client.query("INSERT INTO auth.users(id,data) VALUES($1,$2)", [
          id,
          {
            _id: id,
            projectId,
            isAnonymous: guests.has(name),
            methods: [],
            status: "active",
          },
        ]);
      for (const f of input.fixtures) {
        await budget();
        if (f.values && Object.hasOwn(f.values, "user_id"))
          throw new AppDatabaseError(
            "Use the fixture actor for ownership, not a user_id field.",
          );
        const prepared = compileQuery(
          {
            table: f.table,
            action: "insert",
            values: fields(f.table, f.values),
          },
          schema,
          true,
        );
        // Seed under scoped manager authority; cases below use the actual unprivileged runtime role.
        await client.query(
          `SET LOCAL ROLE ${q(projectNames(projectId).manager)}`,
        );
        const withIdentity = {
          ...prepared,
          sql: prepared.sql
            .replace(/\) VALUES\(/, ",id,user_id) VALUES(")
            .replace(
              /\) RETURNING \*$/,
              `,$${prepared.params.length + 1},$${prepared.params.length + 2}) RETURNING *`,
            ),
          params: [...prepared.params, ids.get(f.name), actors.get(f.actor)],
        };
        await boundedQuery(
          client,
          withIdentity.sql,
          withIdentity.params,
          1,
          65536,
          2,
        );
      }
      for (const c of input.cases) {
        await budget();
        if (
          !c ||
          Object.keys(c).some(
            (k) =>
              !["name", "scenario", "actor", "query", "expected"].includes(k),
          ) ||
          typeof c.name !== "string" ||
          c.name.length < 1 ||
          c.name.length > 100 ||
          (c.scenario !== undefined &&
            (typeof c.scenario !== "string" ||
              !c.scenario.trim() ||
              c.scenario.length > 160)) ||
          report.cases.some((r) => r.name === c.name) ||
          (c.actor !== null && !actors.has(c.actor)) ||
          !c.expected ||
          Object.keys(c.expected).some(
            (k) => !["rowCount", "fixtures", "denied"].includes(k),
          ) ||
          (c.expected.denied !== undefined &&
            typeof c.expected.denied !== "boolean") ||
          (c.expected.rowCount !== undefined &&
            (!Number.isInteger(c.expected.rowCount) ||
              c.expected.rowCount < 0 ||
              c.expected.rowCount > 1)) ||
          (c.expected.fixtures !== undefined &&
            (!Array.isArray(c.expected.fixtures) ||
              c.expected.fixtures.length > 1 ||
              c.expected.fixtures.some((name) => typeof name !== "string"))) ||
          Object.keys(c.expected).length !== 1 ||
          c.expected.denied === false
        )
          throw new AppDatabaseError(
            `Invalid access case ${JSON.stringify(c?.name ?? "unnamed")}: use a unique name, actor:null for a signed-out visitor or a declared name for a signed-in account, and expected with exactly ONE of denied:true, rowCount:0|1 or fixtures:[]|['name']. Read get_app_database_capabilities(topic:testing).`,
          );
        const reference = c.query?.filters?.id as
          | { fixture?: string }
          | undefined;
        if (
          c.query?.action !== "insert" &&
          (!reference ||
            typeof reference !== "object" ||
            Object.keys(reference).length !== 1 ||
            !reference.fixture ||
            ![
              c.query.table,
              schema.tables.find((t) => t.name === c.query.table)?.viewOf,
            ].includes(fixtureTables.get(reference.fixture)))
        )
          throw new AppDatabaseError(
            "Tests may only target an exact synthetic fixture ID; existing customer records cannot be selected or mutated.",
          );
        const query = {
          ...c.query,
          ...(c.query.values
            ? {
                values: fields(c.query.table, c.query.values),
              }
            : {}),
          ...(c.query.filters
            ? {
                filters: fields(c.query.table, c.query.filters),
              }
            : {}),
        };
        if (
          query.where ||
          query.aggregate ||
          query.include ||
          query.after ||
          query.expectedAffectedRows !== undefined
        )
          throw new AppDatabaseError(
            "Access tests use exact-fixture CRUD only; query/aggregate behavior has separate tests.",
          );
        // Validate malformed queries as tool errors, not as evidence of RLS denials.
        const prepared = compileQuery(query, schema);
        const actor = fixtureActor(
          c.actor,
          input.fixtures.find((f) => f.name === reference?.fixture)?.actor,
          guests,
        );
        const allowed =
          c.expected.denied !== true &&
          (c.expected.rowCount === 1 || Boolean(c.expected.fixtures?.length));
        const scenario = c.scenario?.trim();
        if (
          scenario !== undefined &&
          !schema.accessReview?.expectations.some(
            (e) =>
              scenarioKey(e) ===
              scenarioKey({
                table: query.table,
                action: query.action,
                actor,
                allowed,
                scenario,
              }),
          )
        )
          throw new AppDatabaseError(
            `Scenario must exactly match a recorded access expectation. Case ${JSON.stringify(c.name)} executes ${query.table}.${query.action} as ${actor}, expecting ${allowed ? "allow" : "deny"}, scenario ${JSON.stringify(scenario)}. Use actor:null for anonymous (not a declared account named anonymous); INSERT concerns the caller's NEW row and uses owner/guest_owner. Copy the matching scenario from get_app_database_schema. Matching actor/action expectations: ${JSON.stringify(
              schema.accessReview?.expectations
                .filter(
                  (e) =>
                    e.table === query.table &&
                    e.actor === actor &&
                    e.action === query.action,
                )
                .map((e) => ({ allowed: e.allowed, scenario: e.scenario }))
                .slice(0, 3) || [],
            )}.`,
          );
        await client.query(
          `SET LOCAL ROLE ${q(projectNames(projectId).runtime)}`,
        );
        await client.query(
          "SELECT set_config('bump.user_id',$1,true),set_config('bump.user_kind',$2,true)",
          [
            c.actor === null ? "" : actors.get(c.actor),
            c.actor === null
              ? "anonymous"
              : guests.has(c.actor)
                ? "guest"
                : "member",
          ],
        );
        await client.query("SAVEPOINT bump_case");
        let observed: "denied" | number;
        let actualIds: string[] = [];
        try {
          const result = await boundedQuery(
            client,
            prepared.sql,
            prepared.params,
            1,
            65536,
            2,
          );
          await client.query("SET CONSTRAINTS ALL IMMEDIATE");
          observed =
            query.action === "select"
              ? result.rows.length
              : result.rowCount || 0;
          actualIds = result.rows.map((r) => r.id).sort();
        } catch (error) {
          // Only PostgreSQL permission/RLS violations count as denial, never bad data, timeouts or internal errors.
          if ((error as any).code !== "42501") throw error;
          observed = "denied";
        } finally {
          await client.query("ROLLBACK TO SAVEPOINT bump_case");
          await client.query("RELEASE SAVEPOINT bump_case");
        }
        const expectedIds = c.expected.fixtures
          ?.map((name) => {
            if (!ids.has(name))
              throw new AppDatabaseError(
                "Expected fixtures must name declared records.",
              );
            return ids.get(name)!;
          })
          .sort();
        const passed = c.expected.denied
          ? observed === "denied" || observed === 0
          : observed !== "denied" &&
            (c.expected.rowCount === undefined ||
              observed === c.expected.rowCount) &&
            (!expectedIds || canonical(expectedIds) === canonical(actualIds));
        if (
          !c.expected.denied &&
          c.expected.rowCount === undefined &&
          !expectedIds
        )
          throw new AppDatabaseError(
            "Each case requires a denial, rowCount or expected fixture list.",
          );
        report.cases.push({
          name: c.name,
          table: query.table,
          action: query.action,
          passed,
          observed,
          actor,
          allowed,
          ...(scenario !== undefined ? { scenario } : {}),
        });
      }
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
  report.passed = report.cases.every((c) => c.passed);
  signal?.throwIfAborted();
  await withProjectTransaction(projectId, "owner", async (client) => {
    if (
      (await client.query("SELECT revision FROM bump_internal.state")).rows[0]
        .revision !== schema.revision
    )
      throw new AppDatabaseError(
        "Schema changed while testing; rerun fixtures.",
      );
    await client.query(
      "CREATE TABLE IF NOT EXISTS bump_internal.access_tests(id uuid PRIMARY KEY,revision integer NOT NULL,contract_hash text NOT NULL,report jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now())",
    );
    await client.query(
      "INSERT INTO bump_internal.access_tests(id,revision,contract_hash,report) VALUES($1,$2,$3,$4)",
      [randomUUID(), schema.revision, policyContractHash(schema), report],
    );
    await client.query(
      "DELETE FROM bump_internal.access_tests WHERE id IN (SELECT id FROM bump_internal.access_tests ORDER BY created_at DESC OFFSET 64)",
    );
  });
  const missing = missingAccessTests(
    schema,
    await accessTestEvidence(projectId, schema),
  );
  if (!missing.length && AppDatabaseBinding.db.readyState === 1)
    await AppDatabaseBinding.updateOne(
      {
        projectId,
        $or: [
          { "policyWarning.contractHash": policyContractHash(schema) },
          { "policyWarning.revision": { $lt: schema.revision } },
        ],
      },
      { $unset: { policyWarning: 1 } },
    );
  return {
    ...report,
    revision: schema.revision,
    fixturesRolledBack: true,
    complete: missing.length === 0,
    missing,
  };
}
