import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  applyDatabaseMigration,
  getDatabaseSchema,
  parseTableDefinitions,
} from "../server/services/app-database/schema.ts";
import { planDatabaseAccess } from "../server/services/app-database/access.ts";
import {
  storeAccessPlan,
  applyReviewedDatabaseMigration,
} from "../server/services/app-database/access-plans.ts";
import { runtimeQuery } from "../server/services/app-database/runtime.ts";
import { withProjectTransaction } from "../server/services/app-database/postgres.ts";
import {
  testDatabaseAccess,
  accessTestEvidence,
  missingAccessTests,
} from "../server/services/app-database/access-tests.ts";
import { managedTimestampName } from "../server/services/app-database/managed-timestamps.ts";
import {
  projectNames,
  quoteIdentifier as q,
} from "../server/services/app-database/config.ts";

/** Runs inside the parent acceptance suite's disposable local project and cleanup. */
export async function testDatabaseIntegrity(projectId, pass) {
  const A = { id: randomBytes(12).toString("hex") },
    B = { id: randomBytes(12).toString("hex") };
  const table = parseTableDefinitions([
    {
      name: "articles",
      access: "public_read",
      columns: [
        {
          name: "title",
          type: "text",
          nullable: false,
          minLength: 2,
          maxLength: 40,
        },
        { name: "published", type: "boolean", nullable: false, default: false },
        {
          name: "modified_at",
          type: "timestamp",
          nullable: false,
          default: { generated: "now" },
          onUpdate: "now",
        },
      ],
      indexes: [{ name: "public_time", columns: ["published", "created_at"] }],
      rules: {
        select: {
          op: "any",
          rules: [
            { op: "owner" },
            { op: "eq", column: "published", value: true },
          ],
        },
        insert: { op: "member" },
        update: { using: { op: "owner" }, check: { op: "owner" } },
        delete: { op: "owner" },
      },
      writable: {
        insert: ["title", "published"],
        update: ["title", "published"],
      },
    },
  ])[0];
  const cases = [
    {
      name: "author draft",
      actor: "alice",
      action: "select",
      fixture: "draft",
      allowed: true,
    },
    {
      name: "other published",
      actor: "bob",
      action: "select",
      fixture: "public",
      allowed: true,
    },
    {
      name: "other draft",
      actor: "bob",
      action: "select",
      fixture: "draft",
      allowed: false,
    },
    {
      name: "anonymous published",
      actor: null,
      action: "select",
      fixture: "public",
      allowed: true,
    },
    {
      name: "anonymous draft",
      actor: null,
      action: "select",
      fixture: "draft",
      allowed: false,
    },
    { name: "author create", actor: "alice", action: "insert", allowed: true },
    { name: "anonymous create", actor: null, action: "insert", allowed: false },
    ...["update", "delete"].flatMap((action) => [
      {
        name: `author ${action}`,
        actor: "alice",
        action,
        fixture: "draft",
        allowed: true,
      },
      {
        name: `other ${action}`,
        actor: "bob",
        action,
        fixture: "public",
        allowed: false,
      },
      {
        name: `anonymous ${action}`,
        actor: null,
        action,
        fixture: "public",
        allowed: false,
      },
    ]),
  ];
  const expectations = cases.map((c) => ({
    table: table.name,
    actor:
      c.actor === null
        ? "anonymous"
        : c.actor === "alice"
          ? "owner"
          : "other_member",
    action: c.action,
    allowed: c.allowed,
    scenario: c.name,
  }));
  let before = await getDatabaseSchema(projectId);
  const plan = planDatabaseAccess(
    projectId,
    "local-integrity-owner",
    [table],
    before,
    {
      expectedRevision: before.revision,
      purpose:
        "Published articles with private author drafts and immutable server timestamps",
      expectations,
      context:{audiences:[{table:'articles',audience:'public',reason:'Anyone can read published articles; drafts stay with the author.'}],stateChecks:[{table:'articles',action:'select',actor:'other_member',allowedScenario:'other published',deniedScenario:'other draft'}]},
    },
  );
  const savedPlan = await storeAccessPlan(
    projectId,
    "local-integrity-owner",
    plan,
  );
  assert.match(savedPlan.planId, /^[a-f0-9-]{36}$/);
  assert.equal(savedPlan.planId.includes("."), false);
  await assert.rejects(
    applyReviewedDatabaseMigration(projectId, "other-owner", {
      planId: savedPlan.planId,
    }),
    /another project\/account/,
  );
  await assert.rejects(
    applyReviewedDatabaseMigration(projectId, "local-integrity-owner", {
      planId: savedPlan.planId,
      expectedRevision: before.revision + 1,
    }),
    /revision does not match/,
  );
  await assert.rejects(
    applyReviewedDatabaseMigration(projectId, "local-integrity-owner", {
      planId: savedPlan.planId,
      tables: [{ ...table, indexes: [] }],
    }),
    /Access plan does not match/,
  );
  let current = await applyReviewedDatabaseMigration(
    projectId,
    "local-integrity-owner",
    { planId: savedPlan.planId },
  );
  assert.equal(
    (
      await applyReviewedDatabaseMigration(projectId, "local-integrity-owner", {
        planId: savedPlan.planId,
      })
    ).revision,
    current.revision,
  );
  await withProjectTransaction(projectId, "owner", async (c) => {
    await c.query("SAVEPOINT plan_permissions");
    await c.query(`SET LOCAL ROLE ${q(projectNames(projectId).manager)}`);
    await assert.rejects(
      c.query("SELECT id FROM bump_internal.access_plans"),
      (e) => e.code === "42501",
    );
    await c.query("ROLLBACK TO SAVEPOINT plan_permissions");
    await c.query(
      "UPDATE bump_internal.access_plans SET expires_at=now()-interval '1 second' WHERE id=$1",
      [savedPlan.planId],
    );
  });
  await assert.rejects(
    applyReviewedDatabaseMigration(projectId, "local-integrity-owner", {
      planId: savedPlan.planId,
    }),
    /expired/,
  );
  pass(
    "Short stored plans apply exact reviewed definitions, fence actors/revisions/changes, deduplicate retries, expire and remain inaccessible to app management SQL",
  );
  assert.ok(current.tables.every((t) => t.verified));
  const native = async (identity, action, extra = {}) =>
    runtimeQuery(projectId, { table: "articles", action, ...extra }, identity);
  const article = (await native(A, "insert", { values: { title: "🍲é中" } }))
    .rows[0];
  assert.equal(article.published, false);
  assert.ok(article.modified_at);
  for (const title of ["x", "x".repeat(41)])
    await assert.rejects(
      native(A, "update", { filters: { id: article.id }, values: { title } }),
      (e) => e.code === "23514",
    );
  await assert.rejects(
    native(A, "insert", {
      values: { title: "bad timestamp", modified_at: "2000-01-01T00:00:00Z" },
    }),
    /not writable/,
  );
  await withProjectTransaction(projectId, "owner", async (client) => {
    await client.query("SAVEPOINT stamp_grants");
    await client.query(`SET LOCAL ROLE ${q(projectNames(projectId).runtime)}`);
    await assert.rejects(
      client.query(
        "INSERT INTO app.articles(title,modified_at) VALUES('spoof',now())",
      ),
      (e) => e.code === "42501",
    );
    await client.query("ROLLBACK TO SAVEPOINT stamp_grants");
  });
  await withProjectTransaction(projectId, "owner", (c) =>
    c.query("SELECT pg_sleep(0.01)"),
  );
  const updated = (
    await native(A, "update", {
      filters: { id: article.id },
      values: { title: "Updated" },
    })
  ).rows[0];
  assert.ok(new Date(updated.modified_at) > new Date(article.modified_at));
  assert.equal(+new Date(updated.created_at), +new Date(article.created_at));
  assert.equal(
    (
      await native(B, "update", {
        filters: { id: article.id },
        values: { title: "stolen" },
      })
    ).rowCount,
    0,
  );
  pass(
    "Managed timestamps move on real authorized updates; API/SQL grants block spoofing and PostgreSQL enforces Unicode text bounds",
  );

  const input = {
    expectedRevision: current.revision,
    actors: ["alice", "bob"],
    fixtures: [
      {
        name: "draft",
        table: "articles",
        actor: "alice",
        values: { title: "Private draft" },
      },
      {
        name: "public",
        table: "articles",
        actor: "alice",
        values: { title: "Public article", published: true },
      },
    ],
    cases: cases.map((c) => ({
      name: c.name,
      scenario: c.name,
      actor: c.actor,
      query: {
        table: "articles",
        action: c.action,
        ...(c.fixture ? { filters: { id: { fixture: c.fixture } } } : {}),
        ...(["insert", "update"].includes(c.action)
          ? { values: { title: "Synthetic write" } }
          : {}),
      },
      expected: c.allowed ? { rowCount: 1 } : { denied: true },
    })),
  };
  // Command coverage alone no longer certifies the app's access contract.
  for(const [table,column] of [['notes','content'],['announcements','title']]){
    input.fixtures.push({name:table,table,actor:'alice',values:{[column]:'Synthetic preset row'}});
    for(const action of ['select','insert','update','delete'])for(const actor of action==='insert'?['alice',null]:['alice','bob',null]){
      const allowed=action==='select'?(actor==='alice'||table==='announcements'):actor==='alice';
      input.cases.push({name:`preset ${table} ${action} ${actor||'anonymous'}`,actor,query:{table,action,...(action==='insert'?{}:{filters:{id:{fixture:table}}}),...(['insert','update'].includes(action)?{values:{[column]:'Synthetic write'}}:{})},expected:allowed?{rowCount:1}:{denied:true}});
    }
  }
  await testDatabaseAccess(projectId, { ...input, cases: [input.cases[0]] });
  assert.ok(
    missingAccessTests(
      current,
      await accessTestEvidence(projectId, current),
    ).some((k) => k.includes("anonymous")),
  );
  const report = await testDatabaseAccess(projectId, input);
  assert.equal(report.passed, true);
  assert.equal(report.fixturesRolledBack, true);
  assert.deepEqual(
    missingAccessTests(current, await accessTestEvidence(projectId, current)),
    [],
  );
  assert.equal(
    (await native(A, "select", { filters: { title: "Private draft" } })).rows
      .length,
    0,
  );
  await assert.rejects(
    testDatabaseAccess(projectId, {
      ...input,
      cases: [{ ...input.cases[0], actor: "bob" }],
    }),
    /Scenario must exactly match/,
  );
  // A scenario that incorrectly declares permission is persisted as failed evidence.
  const failed = {
    ...input.cases[2],
    scenario: undefined,
    expected: { rowCount: 1 },
  };
  assert.equal(
    (await testDatabaseAccess(projectId, { ...input, cases: [failed] })).passed,
    false,
  );
  await testDatabaseAccess(projectId, { ...input, cases: [input.cases[0]] });
  assert.ok(
    missingAccessTests(
      current,
      await accessTestEvidence(projectId, current),
    ).some((k) => k.includes("failed:")),
  );
  // Correct the same asserted outcome/state (not another actor or an unrelated state).
  const corrected = {
    ...failed,
    query: { ...failed.query, filters: { id: { fixture: "public" } } },
  };
  assert.equal(
    (await testDatabaseAccess(projectId, { ...input, cases: [corrected] }))
      .passed,
    true,
  );
  assert.deepEqual(
    missingAccessTests(current, await accessTestEvidence(projectId, current)),
    [],
  );
  pass(
    "Real policy evidence requires every declared state and inferred identity; partial evidence, false ownership labels and unrelated retries cannot pass the build gate",
  );

  // Trusted backup insertion keeps recorded timestamps, while normal updates stay managed.
  const preserved = "2001-02-03T04:05:06.000Z";
  await withProjectTransaction(projectId, "owner", async (c) => {
    await c.query(`SET LOCAL ROLE ${q(projectNames(projectId).manager)}`);
    const restored = (
      await c.query(
        "INSERT INTO app.articles(title,user_id,modified_at) VALUES($1,$2,$3) RETURNING modified_at",
        ["Restored", A.id, preserved],
      )
    ).rows[0];
    assert.equal(new Date(restored.modified_at).toISOString(), preserved);
  });
  const trigger = managedTimestampName("articles");
  await withProjectTransaction(projectId, "owner", (c) =>
    c.query(`ALTER TABLE app.articles DISABLE TRIGGER ${q(trigger)}`),
  );
  assert.equal(
    (await getDatabaseSchema(projectId)).tables.find(
      (t) => t.name === "articles",
    ).verified,
    false,
  );
  await assert.rejects(native(A, "select"), /changed/);
  await withProjectTransaction(projectId, "owner", (c) =>
    c.query(`ALTER TABLE app.articles ENABLE TRIGGER ${q(trigger)}`),
  );
  await withProjectTransaction(projectId, "owner", (c) =>
    c.query(`ALTER FUNCTION bump_internal.${q(trigger)}() SECURITY DEFINER`),
  );
  assert.equal(
    (await getDatabaseSchema(projectId)).tables.find(
      (t) => t.name === "articles",
    ).verified,
    false,
  );
  await withProjectTransaction(projectId, "owner", (c) =>
    c.query(`ALTER FUNCTION bump_internal.${q(trigger)}() SECURITY INVOKER`),
  );
  current = await getDatabaseSchema(projectId);
  assert.ok(current.tables.every((t) => t.verified));
  const evolved = {
    ...table,
    columns: [
      ...table.columns,
      {
        name: "audited_at",
        type: "timestamp",
        nullable: false,
        default: { generated: "now" },
        onUpdate: "now",
      },
    ],
  };
  const evolvedPlan = planDatabaseAccess(
    projectId,
    "local-integrity-owner",
    [evolved],
    current,
    {
      expectedRevision: current.revision,
      purpose:
        "Add a compatible managed audit timestamp without rewriting ownership or access",
      expectations,
    },
  );
  current = await applyDatabaseMigration(
    projectId,
    [evolved],
    current.revision,
    { actor: "local-integrity-owner", planId: evolvedPlan.planId },
  );
  assert.ok(current.tables.every((t) => t.verified));
  assert.ok(
    (await native(A, "select", { filters: { id: article.id } })).rows[0]
      .audited_at,
  );
  const omitted = structuredClone(evolved);
  for (const column of omitted.columns) {
    delete column.default;
    delete column.onUpdate;
  }
  const inheritedPlan = planDatabaseAccess(
    projectId,
    "local-integrity-owner",
    [omitted],
    current,
    {
      expectedRevision: current.revision,
      purpose:
        "Preserve managed defaults and triggers during compatible schema planning",
      expectations,
    },
  );
  const inherited = await applyDatabaseMigration(
    projectId,
    [omitted],
    current.revision,
    { actor: "local-integrity-owner", planId: inheritedPlan.planId },
  );
  assert.ok(inherited.tables.every((t) => t.verified));
  current = inherited;
  const retainedPlan = planDatabaseAccess(
    projectId,
    "local-integrity-owner",
    [evolved],
    current,
    {
      expectedRevision: current.revision,
      purpose:
        "Bound owner review storage independently of generated application records",
      expectations,
    },
  );
  for (let i = 0; i < 17; i++)
    await storeAccessPlan(projectId, "local-integrity-owner", retainedPlan);
  assert.equal(
    await withProjectTransaction(
      projectId,
      "owner",
      async (c) =>
        (
          await c.query(
            "SELECT count(*)::int AS count FROM bump_internal.access_plans",
          )
        ).rows[0].count,
    ),
    16,
  );
  pass(
    "Compatible timestamp additions backfill existing rows and omitted managed options inherit without weakening protection",
  );
  const expectationsBefore = current.accessReview.expectations;
  const contextBefore=current.accessReview.context;
  const unrelated = {
    name: "inventory",
    access: "private",
    columns: [{ name: "label", type: "text", nullable: false, maxLength: 80 }],
  };
  current = await applyDatabaseMigration(
    projectId,
    [unrelated],
    current.revision,
  );
  assert.deepEqual(current.accessReview.expectations, expectationsBefore);
  assert.deepEqual(current.accessReview.context,contextBefore);
  assert.ok(
    missingAccessTests(current, await accessTestEvidence(projectId, current))
      .length,
  );
  pass(
    "Trusted restore INSERT preserves timestamps; disabled or privileged trigger drift fails closed; additive tables preserve access scenarios and invalidate old evidence",
  );
}
