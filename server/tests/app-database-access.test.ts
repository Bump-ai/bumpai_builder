import test from "node:test";
import assert from "node:assert/strict";
import {
  planDatabaseAccess,
  verifyAccessPlan,
  expectedAccess,
  validateAccessExpectations,
  validateAccessRelationships,
  policyExpressions,
} from "../services/app-database/access.js";
import { parseTableDefinitions } from "../services/app-database/schema.js";
const project = "a".repeat(24),
  actor = "fixture-owner";
const tables = () =>
  parseTableDefinitions([
    {
      name: "posts",
      access: "member_read",
      columns: [{ name: "body", type: "text", nullable: false }],
    },
  ]);
const expectations = [
  { table: "posts", actor: "owner", action: "select", allowed: true },
  { table: "posts", actor: "other_member", action: "select", allowed: true },
  { table: "posts", actor: "anonymous", action: "select", allowed: false },
  { table: "posts", actor: "other_member", action: "update", allowed: false },
];
test("access plans bind project, actor, exact definitions, revision and expiry", (context) => {
  const saved = Object.fromEntries(
    [
      "BUMP_DATABASE_ROLE_SECRET",
      "BUMP_DATABASE_ADMIN_URL",
      "BUMP_LOCAL_MODE",
      "BUMP_DATABASE_NAMESPACE",
    ].map((k) => [k, process.env[k]]),
  );
  process.env.BUMP_DATABASE_ROLE_SECRET = "fixture-only-role-key".repeat(3);
  process.env.BUMP_DATABASE_ADMIN_URL =
    "postgresql://fixture:fixture@127.0.0.1/postgres";
  process.env.BUMP_LOCAL_MODE = "true";
  process.env.BUMP_DATABASE_NAMESPACE = "bump_test";
  try {
    const table = tables(),
      schema = { revision: 3, tables: [] };
    const plan = planDatabaseAccess(project, actor, table, schema, {
      expectedRevision: 3,
      purpose: "Signed-in forum members read each other’s posts.",
      expectations,
    });
    assert.equal(
      verifyAccessPlan(plan.planId, project, actor, table, 3).purpose,
      plan.purpose,
    );
    const fenced = planDatabaseAccess(
      project,
      actor,
      table,
      schema,
      {
        expectedRevision: 3,
        purpose: "Shared member forum after native backend recovery.",
        expectations,
      },
      1,
    );
    assert.throws(() =>
      verifyAccessPlan(fenced.planId, project, actor, table, 3, 2),
    );
    process.env.BUMP_DATABASE_NAMESPACE = "bump_other";
    assert.throws(() =>
      verifyAccessPlan(plan.planId, project, actor, table, 3),
    );
    process.env.BUMP_DATABASE_NAMESPACE = "bump_test";
    const rejected: Parameters<typeof verifyAccessPlan>[] = [
      [plan.planId, "b".repeat(24), actor, table, 3],
      [plan.planId, project, "other", table, 3],
      [plan.planId, project, actor, table, 4],
      [
        plan.planId,
        project,
        actor,
        [{ ...table[0], access: "public_read" }],
        3,
      ],
      [plan.planId + "tamper", project, actor, table, 3],
    ];
    for (const args of rejected) assert.throws(() => verifyAccessPlan(...args));
    const now = Date.now();
    context.mock.method(Date, "now", () => now + 301000);
    assert.throws(() =>
      verifyAccessPlan(plan.planId, project, actor, table, 3),
    );
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
test("context expectations reject private-journal substitution, missing coverage and permissive writes", () => {
  assert.throws(
    () =>
      validateAccessExpectations(
        [{ ...tables()[0], access: "private" }],
        expectations,
      ),
    /intent conflicts/,
  );
  assert.throws(
    () => validateAccessExpectations(tables(), expectations.slice(0, 2)),
    /Include anonymous/,
  );
  assert.throws(
    () =>
      validateAccessExpectations(
        tables(),
        expectations.map((e) =>
          e.action === "update" ? { ...e, allowed: true } : e,
        ),
      ),
    /intent conflicts/,
  );
  assert.equal(expectedAccess(tables()[0], "guest_owner", "select"), false);
  assert.equal(
    expectedAccess(
      { ...tables()[0], allowGuests: true },
      "guest_other",
      "select",
    ),
    true,
  );
  assert.equal(
    expectedAccess({ ...tables()[0], permissions: [] }, "owner", "select"),
    false,
  );
  assert.equal(
    expectedAccess(
      { ...tables()[0], access: "public_read" },
      "anonymous",
      "select",
    ),
    true,
  );
});
test("shared relationships require readable parent audiences and retain independent child ownership", () => {
  const parent = tables()[0],
    reply = parseTableDefinitions([
      {
        name: "replies",
        access: "member_read",
        columns: [
          {
            name: "post_id",
            type: "uuid",
            nullable: false,
            references: { table: "posts", column: "id", scope: "shared" },
          },
        ],
      },
    ])[0];
  assert.doesNotThrow(() => validateAccessRelationships([parent, reply]));
  for (const target of [
    { ...parent, access: "private" as const },
    { ...parent, permissions: [] },
    { ...parent, allowGuests: false },
  ]) {
    assert.throws(() =>
      validateAccessRelationships([target, { ...reply, allowGuests: true }]),
    );
  }
  assert.throws(() =>
    validateAccessRelationships([parent, { ...reply, access: "public_read" }]),
  );
  assert.throws(() =>
    validateAccessRelationships([
      parent,
      {
        ...reply,
        columns: reply.columns.map((c) => ({
          ...c,
          references: { ...c.references!, scope: "same_owner" },
        })),
      },
    ]),
  );
  const expressions = policyExpressions(reply);
  assert.match(expressions.owns, /auth.uid\(\)=user_id/);
  assert.match(expressions.read, /EXISTS\(SELECT 1 FROM app\."posts"/);
  assert.match(expressions.read, /auth.uid\(\) IS NOT NULL/);
  assert.throws(() =>
    parseTableDefinitions([
      {
        ...reply,
        columns: reply.columns.map((c) => ({
          ...c,
          references: { ...c.references!, scope: "unchecked" },
        })),
      },
    ]),
  );
});
