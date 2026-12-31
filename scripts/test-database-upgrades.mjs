import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import * as schema from "../server/services/app-database/schema.ts";
import { planDatabaseAccess } from "../server/services/app-database/access.ts";
import {
  runtimeQuery,
  runtimeTransaction,
} from "../server/services/app-database/runtime.ts";
import { withProjectTransaction } from "../server/services/app-database/postgres.ts";
import {
  testDatabaseAccess,
  accessTestEvidence,
} from "../server/services/app-database/access-tests.ts";

export async function testDatabaseUpgrades(projectId, pass) {
  const A = { id: randomBytes(12).toString("hex") },
    B = { id: randomBytes(12).toString("hex") },
    C = { id: randomBytes(12).toString("hex") };
  const ownOrg = {
    op: "exists",
    table: "org_owners",
    matches: [
      { column: "id", source: "row", field: "org_id" },
      { column: "user_id", source: "uid" },
    ],
  };
  const membership = (roles) => ({
    op: "exists",
    table: "memberships",
    matches: [
      { column: "org_id", source: "row", field: "org_id" },
      { column: "subject_id", source: "uid" },
      ...(roles ? [{ column: "role", value: roles }] : []),
    ],
  });
  const shared = {
    op: "exists",
    table: "record_shares",
    matches: [
      { column: "document_id", source: "row", field: "id" },
      { column: "subject_id", source: "uid" },
    ],
  };
  const definitions = schema.parseTableDefinitions([
    {
      name: "org_owners",
      access: "private",
      columns: [{ name: "name", type: "text", nullable: false }],
      rules: {
        select: {
          op: "any",
          rules: [
            { op: "owner" },
            {
              op: "exists",
              table: "memberships",
              matches: [
                { column: "org_id", source: "row", field: "id" },
                { column: "subject_id", source: "uid" },
              ],
            },
          ],
        },
        insert: { op: "owner" },
        update: { using: { op: "owner" }, check: { op: "owner" } },
        delete: { op: "owner" },
      },
    },
    {
      name: "memberships",
      access: "private",
      columns: [
        {
          name: "org_id",
          type: "uuid",
          nullable: false,
          references: { table: "org_owners", column: "id", scope: "reference" },
        },
        { name: "subject_id", type: "text", nullable: false },
        {
          name: "role",
          type: "text",
          nullable: false,
          allowedValues: ["viewer", "editor", "admin"],
        },
      ],
      rules: {
        select: {
          op: "any",
          rules: [
            { op: "owner" },
            { op: "eq", column: "subject_id", value: { claim: "uid" } },
          ],
        },
        insert: ownOrg,
        update: { using: ownOrg, check: ownOrg },
        delete: ownOrg,
      },
      writable: { insert: ["org_id", "subject_id", "role"], update: ["role"] },
      indexes: [
        {
          name: "subject_org",
          columns: ["subject_id", "org_id"],
          unique: true,
        },
      ],
    },
    {
      name: "record_shares",
      access: "private",
      permissions: ["select"],
      columns: [
        {
          name: "document_id",
          type: "uuid",
          nullable: false,
          references: { table: "documents", column: "id", scope: "reference" },
        },
        { name: "subject_id", type: "text", nullable: false },
      ],
      rules: {
        select: { op: "eq", column: "subject_id", value: { claim: "uid" } },
      },
    },
    {
      name: "documents",
      access: "private",
      columns: [
        {
          name: "org_id",
          type: "uuid",
          nullable: false,
          references: { table: "org_owners", column: "id", scope: "reference" },
        },
        { name: "body", type: "text", nullable: false },
        {
          name: "status",
          type: "text",
          nullable: false,
          default: "draft",
          allowedValues: ["draft", "published"],
        },
        {
          name: "amount",
          type: "integer",
          nullable: false,
          default: 0,
          minimum: 0,
          maximum: 1000,
        },
      ],
      rules: {
        select: {
          op: "any",
          rules: [
            membership(),
            shared,
            { op: "eq", column: "status", value: "published" },
          ],
        },
        insert: membership(["editor", "admin"]),
        update: {
          using: membership(["editor", "admin"]),
          check: {
            op: "any",
            rules: [
              membership(["admin"]),
              {
                op: "all",
                rules: [
                  membership(["editor"]),
                  { op: "eq", column: "status", value: "draft" },
                ],
              },
            ],
          },
        },
        delete: membership(["admin"]),
      },
      writable: {
        insert: ["org_id", "body", "status", "amount"],
        update: ["body", "status", "amount"],
      },
    },
    {
      name: "line_items",
      access: "private",
      columns: [
        {
          name: "document_id",
          type: "uuid",
          nullable: false,
          references: { table: "documents", column: "id", scope: "shared" },
        },
        { name: "label", type: "text", nullable: false },
      ],
      rules: { select: { op: "member" }, insert: { op: "member" } },
    },
    {
      name: "json_records",
      access: "private",
      columns: [
        { name: "label", type: "text", nullable: false },
        { name: "payload", type: "json", nullable: false, default: "initial" },
      ],
    },
  ]);
  const inspect = await schema.getDatabaseSchema(projectId);
  const expectations = definitions.flatMap((t) =>
    [
      ["owner", "select", true],
      ["other_member", "select", !!t.rules],
      ["anonymous", "select", false],
      ["other_member", "update", false],
    ].map(([actor, action, allowed]) => ({
      table: t.name,
      actor,
      action,
      allowed,
      scenario:
        actor === "anonymous"
          ? "Unpublished row and no native session"
          : action === "update"
            ? "Non-author outside the permitted organization and not an administrator"
            : actor === "owner"
              ? "Author is a permitted organization member or the explicitly named recipient; parent is visible"
              : "Non-author is a permitted organization member or explicitly named recipient; parent is visible",
    })),
  );
  const plan = planDatabaseAccess(
    projectId,
    "fixture-owner",
    definitions,
    inspect,
    {
      expectedRevision: inspect.revision,
      purpose:
        "Reusable organizations, collaborator roles, explicit record shares and published content.",
      expectations,
    },
  );
  let current = await schema.applyDatabaseMigration(
    projectId,
    definitions,
    inspect.revision,
    { planId: plan.planId, actor: "fixture-owner" },
  );
  assert.ok(current.tables.every((t) => t.verified));
  const query = (who, table, action, rest = {}) =>
    runtimeQuery(projectId, { table, action, ...rest }, who);
  const orgA = (
    await query(A, "org_owners", "insert", { values: { name: "A" } })
  ).rows[0].id;
  const orgC = (
    await query(C, "org_owners", "insert", { values: { name: "C" } })
  ).rows[0].id;
  const memberA = (
    await query(A, "memberships", "insert", {
      values: { org_id: orgA, subject_id: A.id, role: "admin" },
    })
  ).rows[0].id;
  const memberB = (
    await query(A, "memberships", "insert", {
      values: { org_id: orgA, subject_id: B.id, role: "editor" },
    })
  ).rows[0].id;
  await query(C, "memberships", "insert", {
    values: { org_id: orgC, subject_id: C.id, role: "viewer" },
  });
  await assert.rejects(
    query(B, "memberships", "insert", {
      values: { org_id: orgA, subject_id: B.id, role: "admin" },
    }),
    (e) => e.code === "42501",
  );
  assert.equal(
    (
      await query(B, "memberships", "update", {
        filters: { id: memberB },
        values: { role: "admin" },
      })
    ).rowCount,
    0,
  );
  const doc = (
    await query(A, "documents", "insert", {
      values: { org_id: orgA, body: "Draft" },
    })
  ).rows[0];
  assert.equal(doc.status, "draft");
  assert.equal(doc.amount, 0);
  const jsonDefault = (
    await query(A, "json_records", "insert", {
      values: { label: "JSON default" },
    })
  ).rows[0];
  assert.equal(jsonDefault.payload, "initial");
  const jsonObject = (
    await query(A, "json_records", "insert", {
      values: {
        label: "JSON object",
        payload: {
          nested: { actor: "literal application data" },
          items: [1, 2],
        },
      },
    })
  ).rows[0];
  assert.equal(jsonObject.payload.nested.actor, "literal application data");
  assert.equal((await query(B, "documents", "select")).rows.length, 1);
  assert.equal(
    (await query(B, "org_owners", "select", { filters: { id: orgA } })).rows
      .length,
    1,
  );
  assert.equal(
    (await query(C, "org_owners", "select", { filters: { id: orgA } })).rows
      .length,
    0,
  );
  assert.equal(
    (await query({ ...B, kind: "guest" }, "documents", "select")).rows.length,
    0,
  );
  assert.equal((await query(C, "documents", "select")).rows.length, 0);
  assert.equal((await query(undefined, "documents", "select")).rows.length, 0);
  await assert.rejects(
    query(B, "documents", "update", {
      filters: { id: doc.id },
      values: { org_id: orgC },
    }),
  );
  await assert.rejects(
    withProjectTransaction(
      projectId,
      "runtime",
      (client) =>
        client.query("UPDATE app.documents SET org_id=$1 WHERE id=$2", [
          orgC,
          doc.id,
        ]),
      { id: B.id, kind: "member" },
    ),
    (e) => e.code === "42501",
  );
  await assert.rejects(
    query(B, "documents", "update", {
      filters: { id: doc.id },
      values: { status: "published" },
    }),
    (e) => e.code === "42501",
  );
  assert.equal(
    (
      await query(B, "documents", "update", {
        filters: { id: doc.id },
        values: { body: "Collaboration" },
      })
    ).rowCount,
    1,
  );
  assert.equal(
    (await query(B, "documents", "delete", { filters: { id: doc.id } }))
      .rowCount,
    0,
  );
  await assert.rejects(
    query(A, "documents", "update", {
      filters: { id: doc.id },
      values: { amount: -1 },
    }),
    (e) => e.code === "23514",
  );
  await assert.rejects(
    query(A, "documents", "update", {
      filters: { id: doc.id },
      values: { status: "garbage" },
    }),
    (e) => e.code === "23514",
  );
  pass(
    "Organization isolation, collaborative writes, admin-only deletes/publication, protected tenant fields, grant escalation denial and real CHECK/default constraints",
  );
  await runtimeQuery(
    projectId,
    {
      table: "record_shares",
      action: "insert",
      values: { document_id: doc.id, subject_id: C.id, user_id: A.id },
    },
    undefined,
    { operationId: randomUUID(), actor: "fixture-share-admin" },
  );
  assert.equal(
    (await query(C, "documents", "select", { filters: { id: doc.id } })).rows
      .length,
    1,
  );
  assert.equal(
    (
      await query(C, "documents", "update", {
        filters: { id: doc.id },
        values: { body: "stolen" },
      })
    ).rowCount,
    0,
  );
  await query(A, "documents", "update", {
    filters: { id: doc.id },
    values: { status: "published" },
  });
  assert.equal((await query(undefined, "documents", "select")).rows.length, 1);
  assert.equal(
    (await query({ ...B, kind: "guest" }, "documents", "select")).rows.length,
    1,
  );
  await query(A, "documents", "update", {
    filters: { id: doc.id },
    values: { status: "draft" },
  });
  pass(
    "Per-record sharing permits the selected reader only; public visibility follows actual publication state without weakening writes",
  );
  const aggregate = (who) =>
    query(who, "documents", "select", {
      aggregate: {
        metrics: [
          { name: "total", op: "count" },
          { name: "amount_sum", op: "sum", column: "amount" },
        ],
        groupBy: ["status"],
      },
    });
  assert.equal((await aggregate(B)).rows[0].total, "1");
  assert.equal((await aggregate(undefined)).rows.length, 0);
  const item = (
    await query(B, "line_items", "insert", {
      values: { document_id: doc.id, label: "child" },
    })
  ).rows[0];
  const nested = await query(B, "documents", "select", {
    columns: ["id", "body"],
    include: [
      {
        name: "items",
        table: "line_items",
        foreignKey: "document_id",
        columns: ["id", "label"],
      },
    ],
    where: {
      op: "and",
      conditions: [
        { column: "body", op: "contains", value: "collab" },
        { column: "amount", op: "gte", value: 0 },
      ],
    },
  });
  assert.equal(nested.rows[0].items[0].id, item.id);
  assert.equal(nested.rows[0].status, undefined);
  const parent = await query(B, "line_items", "select", {
    include: [
      {
        name: "document",
        table: "documents",
        foreignKey: "document_id",
        relation: "parent",
        columns: ["id", "body"],
      },
    ],
  });
  assert.equal(parent.rows[0].document.id, doc.id);
  await query(A, "memberships", "delete", { filters: { id: memberB } });
  assert.equal((await query(B, "documents", "select")).rows.length, 0);
  assert.equal((await query(B, "line_items", "select")).rows.length, 0);
  assert.equal((await aggregate(B)).rows.length, 0);
  pass(
    "Projections, boolean/text/range filters, bounded relationship nesting and aggregates retain parent/child RLS after membership revocation",
  );
  const steps = [
    {
      table: "documents",
      action: "insert",
      values: { org_id: orgA, body: "atomic" },
      expectedAffectedRows: 1,
    },
    {
      table: "line_items",
      action: "insert",
      values: { document_id: { step: 0, field: "id" }, label: "atomic item" },
      expectedAffectedRows: 1,
    },
  ];
  const tx = { action: "transaction", key: randomUUID(), steps };
  const result = await runtimeTransaction(projectId, tx, A, {
    scope: "epoch0:credentials0",
  });
  assert.equal(result.results.length, 2);
  assert.equal(
    result.results[1].rows[0].document_id,
    result.results[0].rows[0].id,
  );
  const ranked = await query(A, "documents", "select", {
    aggregate: {
      metrics: [{ name: "total", op: "count" }],
      groupBy: ["status"],
    },
    order: [{ column: "total", descending: true }],
  });
  assert.equal(ranked.rows[0].total, "2");
  const replay = await runtimeTransaction(projectId, tx, A, {
    scope: "epoch0:credentials0",
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.results[0].rows.length, 0);
  await assert.rejects(
    runtimeTransaction(
      projectId,
      {
        ...tx,
        steps: [
          { ...steps[0], values: { ...steps[0].values, body: "changed" } },
        ],
      },
      A,
      { scope: "epoch0:credentials0" },
    ),
  );
  await assert.rejects(
    runtimeTransaction(projectId, tx, A, { scope: "epoch1:credentials0" }),
  );
  const before = (await aggregate(A)).rows[0].total;
  await assert.rejects(
    runtimeTransaction(
      projectId,
      {
        action: "transaction",
        key: randomUUID(),
        steps: [
          steps[0],
          {
            table: "documents",
            action: "update",
            filters: { id: doc.id },
            values: { amount: -3 },
            expectedAffectedRows: 1,
          },
        ],
      },
      A,
      { scope: "epoch0:credentials0" },
    ),
    (e) => e.code === "23514",
  );
  assert.equal((await aggregate(A)).rows[0].total, before);
  await assert.rejects(
    runtimeTransaction(
      projectId,
      {
        action: "transaction",
        key: randomUUID(),
        steps: [
          steps[0],
          {
            table: "documents",
            action: "update",
            filters: { id: doc.id },
            where: { column: "amount", op: "eq", value: 50 },
            values: { amount: 20 },
            expectedAffectedRows: 1,
          },
        ],
      },
      A,
      { scope: "epoch0:credentials0" },
    ),
    (e) => e.code === "APP_DATABASE_CONFLICT",
  );
  assert.equal((await aggregate(A)).rows[0].total, before);
  pass(
    "Single-connection transactions create related records atomically, deduplicate retries, reject changed payload/auth scopes and roll back CHECK/precondition failures",
  );
  const cursorPage = await query(A, "documents", "select", {
    columns: ["id", "created_at"],
    order: [{ column: "created_at", descending: true }],
    limit: 1,
  });
  const next = await query(A, "documents", "select", {
    columns: ["id"],
    order: [{ column: "created_at", descending: true }],
    limit: 1,
    after: {
      id: cursorPage.rows[0].id,
      created_at: cursorPage.rows[0].created_at,
    },
  });
  assert.equal(next.rows.length, 1);
  assert.notEqual(next.rows[0].id, cursorPage.rows[0].id);
  pass(
    "Stable keyset pagination includes an exact ID tie-breaker and preserves projected fields",
  );
  const testReport = await testDatabaseAccess(projectId, {
    expectedRevision: current.revision,
    actors: ["owner", "outsider", "guest"],
    guests: ["guest"],
    fixtures: [
      {
        name: "org",
        table: "org_owners",
        actor: "owner",
        values: { name: "Synthetic" },
      },
      {
        name: "json_fixture",
        table: "json_records",
        actor: "owner",
        values: {
          label: "Synthetic JSON",
          payload: { actor: "literal JSON, not an actor reference" },
        },
      },
      {
        name: "guest_org",
        table: "org_owners",
        actor: "guest",
        values: { name: "Guest fixture" },
      },
    ],
    cases: [
      {
        name: "JSON owner reads literal data",
        actor: "owner",
        query: {
          table: "json_records",
          action: "select",
          filters: { id: { fixture: "json_fixture" } },
        },
        expected: { fixtures: ["json_fixture"] },
      },
      {
        name: "guest owner requires explicit guest policy",
        actor: "guest",
        query: {
          table: "org_owners",
          action: "select",
          filters: { id: { fixture: "guest_org" } },
        },
        expected: { denied: true },
      },
      {
        name: "owner reads",
        actor: "owner",
        query: {
          table: "org_owners",
          action: "select",
          filters: { id: { fixture: "org" } },
        },
        expected: { fixtures: ["org"] },
      },
      {
        name: "outsider denied",
        actor: "outsider",
        query: {
          table: "org_owners",
          action: "select",
          filters: { id: { fixture: "org" } },
        },
        expected: { denied: true },
      },
      {
        name: "anonymous denied",
        actor: null,
        query: {
          table: "org_owners",
          action: "select",
          filters: { id: { fixture: "org" } },
        },
        expected: { rowCount: 0 },
      },
    ],
  });
  assert.equal(testReport.passed, true);
  assert.equal(testReport.fixturesRolledBack, true);
  assert.equal(
    (await query(A, "org_owners", "select", { filters: { name: "Synthetic" } }))
      .rows.length,
    0,
  );
  assert.equal(
    (await accessTestEvidence(projectId, current)).report.passed,
    true,
  );
  pass(
    "Rollback-only RLS tool observes real runtime permissions using synthetic actors and retains revision-bound evidence without persisting fixtures",
  );
  const updated = structuredClone(
    definitions.find((t) => t.name === "documents"),
  );
  updated.columns.push({
    name: "priority",
    type: "integer",
    nullable: false,
    default: 1,
    minimum: 0,
  });
  const newPlan = planDatabaseAccess(
    projectId,
    "fixture-owner",
    [updated],
    current,
    {
      expectedRevision: current.revision,
      purpose:
        "Add a compatible required default-backed priority field without changing existing access.",
      expectations: expectations.filter((e) => e.table === "documents"),
    },
  );
  current = await schema.applyDatabaseMigration(
    projectId,
    [updated],
    current.revision,
    { planId: newPlan.planId, actor: "fixture-owner" },
  );
  assert.equal(
    (await query(A, "documents", "select", { filters: { id: doc.id } })).rows[0]
      .priority,
    1,
  );
  assert.equal(await accessTestEvidence(projectId, current), null);
  await assert.rejects(
    schema.applyDatabaseMigration(
      projectId,
      [
        {
          ...updated,
          columns: updated.columns.map((c) =>
            c.name === "priority" ? { ...c, default: 3 } : c,
          ),
        },
      ],
      current.revision,
    ),
  );
  await withProjectTransaction(projectId, "owner", (client) =>
    client.query(
      "ALTER TABLE app.documents ALTER COLUMN priority SET DEFAULT 2",
    ),
  );
  await assert.rejects(
    query(A, "documents", "select"),
    (e) => e.code === "APP_DATABASE_POLICY_CHANGED",
  );
  pass(
    "Compatible required-column defaults backfill existing rows, contract changes invalidate evidence and actual default drift fails closed",
  );
}
export async function testDatabaseMetadataUpgrades(projectId, pass) {
  const uid = { id: randomBytes(12).toString("hex") },
    tag = randomUUID().toUpperCase(),
    instant = "2026-10-27T00:00:00.000Z";
  const tables = schema.parseTableDefinitions([
    {
      name: "typed_policies",
      access: "private",
      columns: [
        { name: "amount", type: "decimal", nullable: false, default: -1 },
        { name: "tag", type: "uuid", nullable: false },
        {
          name: "deadline",
          type: "timestamp",
          nullable: false,
          default: { generated: "now" },
        },
      ],
      rules: {
        select: {
          op: "all",
          rules: [
            { op: "gte", column: "amount", value: -1 },
            { op: "eq", column: "tag", value: tag },
            { op: "gte", column: "deadline", value: instant },
          ],
        },
        insert: { op: "owner" },
      },
    },
  ]);
  let current = await schema.getDatabaseSchema(projectId);
  const plan = planDatabaseAccess(
    projectId,
    "metadata-fixture",
    tables,
    current,
    {
      expectedRevision: current.revision,
      purpose:
        "Typed numeric, UUID and timestamp policies retain semantic catalog verification.",
      expectations: [
        ["owner", "select", true],
        ["other_member", "select", false],
        ["anonymous", "select", false],
        ["other_member", "update", false],
      ].map(([actor, action, allowed]) => ({
        table: "typed_policies",
        actor,
        action,
        allowed,
        scenario:
          actor === "owner"
            ? "Row matches all configured numeric, UUID and timestamp constants"
            : action === "update"
              ? "UPDATE is not configured"
              : "Row UUID does not match the configured constant",
      })),
    },
  );
  current = await schema.applyDatabaseMigration(
    projectId,
    tables,
    current.revision,
    { planId: plan.planId, actor: "metadata-fixture" },
  );
  await runtimeQuery(
    projectId,
    { table: "typed_policies", action: "insert", values: { tag } },
    uid,
  );
  assert.equal(
    (
      await runtimeQuery(
        projectId,
        { table: "typed_policies", action: "select" },
        uid,
      )
    ).rows.length,
    1,
  );
  pass(
    "Typed negative numeric, UUID and timestamp policy constants survive actual PostgreSQL parsing and catalog normalization",
  );
  for (let batch = 0; batch < 7; batch++) {
    const defs = Array.from({ length: 8 }, (_, i) => ({
      name: `managed_${batch * 8 + i}`,
      access: "private",
      columns: [{ name: "value", type: "text", nullable: true }],
    }));
    current = await schema.applyDatabaseMigration(
      projectId,
      defs,
      current.revision,
    );
  }
  assert.ok(current.tables.length > 50);
  assert.ok(current.tables.every((t) => t.verified));
  assert.equal(
    (await schema.getDatabaseSchema(projectId, ["typed_policies"])).tables
      .length,
    1,
  );
  await withProjectTransaction(projectId, "owner", (client) =>
    client.query("ALTER TABLE app.notes DISABLE ROW LEVEL SECURITY"),
  );
  assert.equal(
    (
      await runtimeQuery(
        projectId,
        { table: "typed_policies", action: "select" },
        uid,
      )
    ).rows.length,
    1,
  );
  await assert.rejects(
    runtimeQuery(projectId, { table: "notes", action: "select" }, uid),
    (e) => e.code === "APP_DATABASE_POLICY_CHANGED",
  );
  pass(
    "Incremental eight-table migrations exceed the former 50-table ceiling with verified policies; this is metadata compatibility, not a production load benchmark",
  );
}
