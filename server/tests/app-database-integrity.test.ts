import test from "node:test";
import assert from "node:assert/strict";
import { parseTableDefinitions } from "../services/app-database/schema.js";
import { constraintSql } from "../services/app-database/column-rules.js";
import { compileQuery } from "../services/app-database/query.js";
import {
  fixtureActor,
  summarizeAccessReports,
  missingScenarioTests,
} from "../services/app-database/access-evidence.js";
import { createAppDatabaseTools } from "../tools/AppDatabaseTools.js";
import { toolParameterSchema } from "../tools/toolParameterSchema.js";
import { databaseCapabilities } from "../services/app-database/capabilities.js";
import { validateAccessExpectations } from "../services/app-database/access.js";
const text = {
  name: "title",
  type: "text",
  nullable: false,
  minLength: 1,
  maxLength: 3,
};
const stamp = {
  name: "changed_at",
  type: "timestamp",
  nullable: false,
  default: { generated: "now" },
  onUpdate: "now",
};
const parse = (columns: any[], extra = {}) =>
  parseTableDefinitions([
    { name: "records", access: "private", columns, ...extra },
  ]);
test("text bounds reject malformed ranges and count Unicode characters consistently with PostgreSQL", () => {
  assert.doesNotThrow(() => parse([{ ...text, default: "🍲é中" }]));
  for (const column of [
    { ...text, default: "" },
    { ...text, default: "four" },
    { ...text, minLength: 4 },
    { ...text, maxLength: -1 },
    { ...text, maxLength: 1.5 },
    { ...text, maxLength: 1048577 },
    { ...text, type: "integer" },
  ])
    assert.throws(() => parse([column]));
  assert.match(
    constraintSql("records", parse([text])[0].columns[0])!.expression,
    /char_length\("title"\)>=1 AND char_length\("title"\)<=3/,
  );
  assert.doesNotThrow(() =>
    parse([{ ...text, nullable: true, default: null }]),
  );
});
test("managed timestamps require safe defaults and cannot enter writable lists or structured writes", () => {
  const table = parse([text, stamp])[0];
  for (const column of [
    { ...stamp, type: "text" },
    { ...stamp, nullable: true },
    { ...stamp, default: undefined },
    { ...stamp, onUpdate: "sql" },
  ])
    assert.throws(() => parse([column]));
  assert.throws(() =>
    parse([stamp], { writable: { insert: ["changed_at"], update: [] } }),
  );
  const schema: any = {
    revision: 1,
    tables: [
      {
        ...table,
        columns: [
          { name: "id", type: "uuid", nullable: false },
          ...table.columns.map((c) => ({
            ...c,
            type: c.type === "timestamp" ? "timestamp with time zone" : c.type,
          })),
        ],
      },
    ],
  };
  for (const service of [false, true])
    for (const action of ["insert", "update"] as const)
      assert.throws(
        () =>
          compileQuery(
            {
              table: "records",
              action,
              values: { changed_at: "2026-01-01T00:00:00Z" },
              ...(action === "update"
                ? { filters: { id: "00000000-0000-4000-8000-000000000000" } }
                : {}),
            },
            schema,
            service,
          ),
        /not writable/,
      );
});
test("model tool schemas preserve timestamp and text options without enlarging the system prompt", () => {
  const tool = createAppDatabaseTools(`project-${"a".repeat(24)}`, "owner")
    .find((t) => t.name === "plan_app_database_access")!
    .toGeminiFunction();
  const input = {
    expectedRevision: 0,
    purpose: "Private records with server integrity",
    tables: parse([text, stamp]),
    expectations: [],
    context:{audiences:[{table:'records',audience:'owner',reason:'These are personal saved records.'}],stateChecks:[]},
  };
  assert.deepEqual(
    toolParameterSchema(tool.parameters as any).parse(input),
    input,
  );
});
test("scenario evidence infers ownership and preserves failures across unrelated passing cases", () => {
  const guests = new Set(["guest"]);
  assert.equal(fixtureActor(null, "alice", guests), "anonymous");
  assert.equal(fixtureActor("bob", "alice", guests), "other_member");
  assert.equal(fixtureActor("alice", "alice", guests), "owner");
  assert.equal(fixtureActor("bob", undefined, guests), "owner");
  assert.equal(fixtureActor("guest", "alice", guests), "guest_other");
  assert.equal(fixtureActor("guest", "guest", guests), "guest_owner");
  const denied: any = {
    name: "private",
    table: "records",
    action: "select",
    actor: "anonymous",
    allowed: false,
    scenario: "private draft",
    observed: 1,
    passed: false,
  };
  const publicCase = {
    ...denied,
    name: "public",
    allowed: true,
    scenario: "published",
    passed: true,
  };
  const records: any = [
    { report: { version: 2, cases: [denied] } },
    { report: { version: 2, cases: [publicCase] } },
  ];
  const schema: any = {
    tables: [
      {
        name: "records",
        rules: { select: { op: "public" } },
        permissions: ["select"],
      },
    ],
    accessReview: {
      expectations: [
        {
          table: "records",
          action: "select",
          actor: "anonymous",
          allowed: false,
          scenario: "private draft",
        },
      ],
    },
  };
  const evidence = summarizeAccessReports(records);
  assert.ok(
    missingScenarioTests(schema, evidence).some((k) =>
      k.includes("failed:private draft"),
    ),
  );
  assert.ok(
    missingScenarioTests(schema, evidence).some((k) =>
      k.includes("deny:private draft"),
    ),
  );
  const fixed = summarizeAccessReports([
    ...records,
    {
      report: { version: 2, cases: [{ ...denied, observed: 0, passed: true }] },
    },
  ]);
  assert.equal(
    missingScenarioTests(schema, fixed).some((k) =>
      k.includes("private draft"),
    ),
    false,
  );
  assert.deepEqual(
    summarizeAccessReports([{ report: { cases: [publicCase] } }]),
    { coverage: [], identities: [], scenarios: [] },
  );
});
test("identical scenario labels cannot substitute another identity, outcome or guest boundary", () => {
  const schema: any = {
    tables: [
      {
        name: "records",
        rules: { select: { op: "public" } },
        permissions: ["select"],
        allowGuests: true,
      },
    ],
    accessReview: {
      expectations: [
        {
          table: "records",
          action: "select",
          actor: "anonymous",
          allowed: false,
          scenario: "draft",
        },
      ],
    },
  };
  const c: any = {
    name: "wrong role",
    table: "records",
    action: "select",
    actor: "owner",
    allowed: false,
    scenario: "draft",
    observed: 0,
    passed: true,
  };
  const missing = missingScenarioTests(
    schema,
    summarizeAccessReports([{ report: { version: 2, cases: [c] } }]),
  );
  assert.ok(missing.includes("records:select:guest_owner"));
  assert.ok(missing.includes("records:select:guest_other"));
  assert.ok(missing.includes("records:select:anonymous:deny:draft"));
});

test("an unlabelled case name cannot overwrite a declared scenario with the same text", () => {
  const c: any = {
    name: "draft",
    table: "records",
    action: "select",
    actor: "anonymous",
    allowed: false,
    scenario: "draft",
    passed: true,
    observed: 0,
  };
  const evidence = summarizeAccessReports([
    { report: { version: 2, cases: [c] } },
    { report: { version: 2, cases: [{ ...c, scenario: undefined }] } },
  ]);
  assert.equal(evidence.scenarios.length, 2);
  assert.ok(evidence.scenarios.some((c) => c.scenario === "draft" && c.passed));
});

test("the agent can apply a reviewed plan with only its short ID", () => {
  const tool = createAppDatabaseTools(`project-${"a".repeat(24)}`, "owner")
    .find((t) => t.name === "apply_app_database_migration")!
    .toGeminiFunction();
  const input = { planId: "11111111-1111-4111-8111-111111111111" };
  assert.deepEqual(
    toolParameterSchema(tool.parameters as any).parse(input),
    input,
  );
});

test("focused anonymous test guidance preserves JSON null through the model tool schema", () => {
  const details = databaseCapabilities("testing").details as any;
  const anonymousCase = details.syntax.cases.find((c: any) => c.actor === null);
  assert.ok(anonymousCase);
  assert.match(details.identities, /actor:null/);
  const tool = createAppDatabaseTools(`project-${"a".repeat(24)}`, "owner")
    .find((t) => t.name === "test_app_database_access")!
    .toGeminiFunction();
  const parsed = toolParameterSchema(tool.parameters as any).parse({
    ...details.syntax,
    cases: [anonymousCase],
  }) as any;
  assert.equal(parsed.cases[0].actor, null);
});

test("access planning rejects an untestable other-member INSERT with a row-ownership explanation", () => {
  const table = parse([{ ...text }], {
    rules: { insert: { op: "member" } },
  })[0];
  for (const actor of ["other_member", "guest_other"])
    assert.throws(
      () =>
        validateAccessExpectations(
          [table],
          [
            {
              table: "records",
              actor,
              action: "insert",
              allowed: true,
              scenario: "Member creates their new row",
            },
          ],
        ),
      /caller owns its NEW row/,
    );
});
