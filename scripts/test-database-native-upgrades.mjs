import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import ts from "typescript";

export async function testNativeDataUpgrades({
  dataCall,
  userToken,
  otherToken,
  first,
  second,
  base,
  pass,
}) {
  const key = randomUUID();
  const input = {
    action: "transaction",
    key,
    steps: [
      {
        table: "notes",
        action: "insert",
        values: { content: "Transaction A" },
        expectedAffectedRows: 1,
      },
      {
        table: "notes",
        action: "insert",
        values: { content: "Transaction B" },
        expectedAffectedRows: 1,
      },
    ],
  };
  const created = await dataCall(input, userToken);
  assert.equal(created.status, 200);
  assert.equal(created.body.results.length, 2);
  const ids = created.body.results.map((r) => r.rows[0].id);
  const replay = await dataCall(input, userToken);
  assert.equal(replay.body.replayed, true);
  assert.equal(replay.body.results[0].rows.length, 0);
  const changed = await dataCall(
    {
      ...input,
      steps: [{ ...input.steps[0], values: { content: "Changed" } }],
    },
    userToken,
  );
  assert.equal(changed.status, 409);
  assert.equal((await dataCall(input, undefined)).status, 401);
  assert.equal((await dataCall(input, userToken, second)).status, 401);
  assert.equal(
    (await dataCall(input, userToken, first, "https://attacker.example"))
      .status,
    403,
  );
  const denied = await dataCall(
    {
      action: "transaction",
      key: randomUUID(),
      steps: [
        {
          table: "notes",
          action: "insert",
          values: { content: "Must roll back" },
          expectedAffectedRows: 1,
        },
        {
          table: "notes",
          action: "update",
          filters: { id: ids[0] },
          values: { content: "Not mine" },
          expectedAffectedRows: 1,
        },
      ],
    },
    otherToken,
  );
  assert.equal(denied.status, 409);
  assert.equal(
    (await dataCall({ table: "notes", action: "select" }, otherToken)).body.rows
      .length,
    0,
  );
  pass(
    "Real native-session HTTP transactions enforce origin/project/identity, rollback RLS precondition failures and deduplicate the exact action key",
  );

  const originalFetch = globalThis.fetch;
  const localStorageDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  let sdkId;
  let clientToken = userToken;
  try {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (name) =>
          name === `bump-app-session-${first._id}` ? clientToken : null,
      },
    });
    globalThis.fetch = (url, options = {}) =>
      originalFetch(url, {
        ...options,
        headers: {
          ...options.headers,
          Origin: new URL(first.publishedUrl).origin,
        },
      });
    const source = (
      await readFile(
        new URL(
          "../server/services/app-database/client-template.ts.txt",
          import.meta.url,
        ),
        "utf8",
      )
    ).replace(
      /import \{ databaseConfig \} from ['"]\.\/config['"];?/,
      `const databaseConfig=${JSON.stringify({ projectId: String(first._id), origin: base })};`,
    );
    const output = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    }).outputText;
    const { database } = await import(
      `data:text/javascript;base64,${Buffer.from(output).toString("base64")}`
    );
    const read = await database.select("notes", {
      columns: ["id", "content"],
      where: { column: "content", op: "contains", value: "Transaction" },
      limit: 1,
    });
    assert.equal(read.rows.length, 1);
    assert.equal(read.rows[0].user_id, undefined);
    const summary = await database.select("notes", {
      aggregate: { metrics: [{ name: "total", op: "count" }] },
    });
    assert.equal(summary.rows[0].total, "2");
    const clientKey = randomUUID();
    const clientSteps = [
      {
        table: "notes",
        action: "insert",
        values: { content: "SDK atomic" },
        expectedAffectedRows: 1,
      },
    ];
    const saved = await database.transaction(clientSteps, clientKey);
    sdkId = saved.results[0].rows[0].id;
    assert.equal(
      (await database.update("notes", sdkId, { content: "SDK author edit" }))
        .rowCount,
      1,
    );
    for (const operation of [
      () => database.update("notes", randomUUID(), { content: "Absent" }),
      () => database.remove("notes", randomUUID()),
    ])
      await assert.rejects(
        operation,
        (e) => e.status === 409 && e.code === "APP_DATABASE_CONFLICT",
      );
    clientToken = otherToken;
    try {
      await assert.rejects(
        database.update("notes", sdkId, { content: "Unauthorized change" }),
        (e) => e.status === 409 && e.code === "APP_DATABASE_CONFLICT",
      );
      await assert.rejects(
        database.remove("notes", sdkId),
        (e) => e.status === 409 && e.code === "APP_DATABASE_CONFLICT",
      );
    } finally {
      clientToken = userToken;
    }
    assert.equal(
      (await database.select("notes", { filters: { id: sdkId } })).rows[0]
        .content,
      "SDK author edit",
    );
    const removable = (
      await database.insert("notes", { content: "SDK confirmed deletion" })
    ).rows[0];
    assert.equal((await database.remove("notes", removable.id)).rowCount, 1);
    await assert.rejects(
      database.remove("notes", removable.id),
      (e) => e.status === 409 && e.code === "APP_DATABASE_CONFLICT",
    );
    pass(
      "Actual generated SDK rejects zero-row/missing/cross-account update and delete as conflicts, preserving data and confirming owner mutations",
    );
    assert.equal(
      (await database.transaction(clientSteps, clientKey)).replayed,
      true,
    );
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      database.select("notes", {}, { signal: controller.signal }),
    );
    pass(
      "Actual maintained generated TypeScript client compiles and performs native HTTP projections, text filters, aggregates, atomic writes, retries and aborts",
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (localStorageDescriptor)
      Object.defineProperty(globalThis, "localStorage", localStorageDescriptor);
    else delete globalThis.localStorage;
    for (const id of [...ids, ...(sdkId ? [sdkId] : [])])
      assert.equal(
        (
          await dataCall(
            { table: "notes", action: "delete", filters: { id } },
            userToken,
          )
        ).body.rowCount,
        1,
      );
  }
}
export async function testNativeAdvancedPolicies({
  projectId,
  aiProjectId,
  tools,
  sources,
  sourceRunner,
  ownerId,
  dataCall,
  first,
  pass,
}) {
  const schema = await import("../server/services/app-database/schema.ts");
  const { planDatabaseAccess } = await import(
    "../server/services/app-database/access.ts"
  );
  const { materializeDatabase, verifyBackendManifest } = await import(
    "../server/services/app-database/source.ts"
  );
  const { runtimeQuery } = await import(
    "../server/services/app-database/runtime.ts"
  );
  const definitions = schema.parseTableDefinitions([
    {
      name: "recovery_orgs",
      access: "private",
      permissions: ["select", "insert"],
      columns: [{ name: "name", type: "text", nullable: false }],
      rules: {
        select: {
          op: "any",
          rules: [
            { op: "owner" },
            {
              op: "exists",
              table: "recovery_memberships",
              matches: [
                { column: "org_id", source: "row", field: "id" },
                { column: "subject_id", source: "uid" },
              ],
            },
          ],
        },
        insert: { op: "owner" },
      },
    },
    {
      name: "recovery_memberships",
      access: "private",
      permissions: ["select", "insert"],
      columns: [
        {
          name: "org_id",
          type: "uuid",
          nullable: false,
          references: {
            table: "recovery_orgs",
            column: "id",
            scope: "reference",
          },
        },
        {
          name: "subject_id",
          type: "text",
          nullable: true,
          accountReference: true,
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
        insert: {
          op: "exists",
          table: "recovery_orgs",
          matches: [
            { column: "id", source: "row", field: "org_id" },
            { column: "user_id", source: "uid" },
          ],
        },
      },
    },
    {
      name: "workflow_records",
      access: "private",
      columns: [
        { name: "body", type: "text", nullable: false },
        {
          name: "updated_at",
          type: "timestamp",
          nullable: false,
          default: { generated: "now" },
          onUpdate: "now",
        },
        {
          name: "status",
          type: "text",
          nullable: false,
          default: "draft",
          allowedValues: ["draft", "published"],
        },
        {
          name: "reviewer_id",
          type: "text",
          nullable: true,
          accountReference: true,
        },
      ],
      rules: {
        select: {
          op: "any",
          rules: [
            { op: "owner" },
            { op: "eq", column: "status", value: "published" },
          ],
        },
        insert: { op: "owner" },
        update: { using: { op: "owner" }, check: { op: "owner" } },
        delete: { op: "owner" },
      },
      writable: { insert: ["body", "status", "reviewer_id"], update: ["body"] },
    },
  ]);
  let current = await schema.getDatabaseSchema(projectId);
  const plan = planDatabaseAccess(
    projectId,
    "local|owner",
    definitions,
    current,
    {
      expectedRevision: current.revision,
      purpose:
        "Reusable owner-authored publication workflow with nullable native reviewer references and actual access fixtures.",
      expectations: definitions.flatMap((t) =>
        [
          ["owner", "select", true],
          ["other_member", "select", false],
          ["anonymous", "select", false],
          ["other_member", "update", false],
        ].map(([actor, action, allowed]) => ({
          table: t.name,
          actor,
          action,
          allowed,
          scenario:
            t.name !== "workflow_records"
              ? actor === "owner"
                ? "Organization creator with its own membership"
                : "Outsider without a matching organization membership"
              : actor === "owner"
                ? "Unpublished draft authored by this member"
                : "Unpublished draft authored by another member",
        })),
      ),
    },
  );
  current = await schema.applyDatabaseMigration(
    projectId,
    definitions,
    current.revision,
    { planId: plan.planId, actor: "local|owner" },
  );
  const published = (
    await runtimeQuery(
      projectId,
      {
        table: "workflow_records",
        action: "insert",
        values: { body: "Public HTTP fixture", status: "published" },
      },
      { id: ownerId },
    )
  ).rows[0];
  const isolatedOrigin = "http://127.0.0.1:5174";
  const publicRead = await dataCall(
    {
      table: "workflow_records",
      action: "select",
      filters: { id: published.id },
    },
    undefined,
    first,
    isolatedOrigin,
  );
  assert.equal(publicRead.status, 200);
  assert.equal(publicRead.body.rows[0].id, published.id);
  const draftRead = await dataCall(
    {
      table: "workflow_records",
      action: "select",
      filters: { status: "draft" },
    },
    undefined,
    first,
    isolatedOrigin,
  );
  assert.equal(draftRead.status, 200);
  assert.equal(draftRead.body.rows.length, 0);
  assert.equal(
    (
      await dataCall(
        { table: "notes", action: "select" },
        undefined,
        first,
        isolatedOrigin,
      )
    ).status,
    403,
  );
  await runtimeQuery(
    projectId,
    {
      table: "workflow_records",
      action: "delete",
      filters: { id: published.id },
    },
    { id: ownerId },
  );
  pass(
    "Unsigned isolated-preview HTTP reads obey conditional public RLS and cannot expose drafts or private tables",
  );
  const preserved = (
    await runtimeQuery(
      projectId,
      {
        table: "workflow_records",
        action: "insert",
        values: {
          body: "Preserve through recovery",
          status: "draft",
          reviewer_id: ownerId,
        },
      },
      { id: ownerId },
    )
  ).rows[0];
  const recoveryOrg = (
    await runtimeQuery(
      projectId,
      {
        table: "recovery_orgs",
        action: "insert",
        values: { name: "Preserved organization" },
      },
      { id: ownerId },
    )
  ).rows[0];
  await runtimeQuery(
    projectId,
    {
      table: "recovery_memberships",
      action: "insert",
      values: { org_id: recoveryOrg.id, subject_id: ownerId },
    },
    { id: ownerId },
  );
  await materializeDatabase(String(aiProjectId), projectId, sourceRunner);
  const manifest = {
    ...JSON.parse(sources.get("src/integrations/bump-database/schema.json")),
    functions: [],
  };
  const basic=await verifyBackendManifest(structuredClone(manifest),projectId);
  assert.equal(basic.policyWarning,undefined);
  await assert.rejects(
    verifyBackendManifest(manifest, projectId,{verificationScope:"deep"}),
    (e) => e.code === "APP_DATABASE_ACCESS_TEST_REQUIRED",
  );
  const warned=await verifyBackendManifest(manifest,projectId,{verificationScope:"deep",allowRlsWarnings:true});
  assert.equal(warned.policyWarning.failedRounds,5);
  // A generated manifest alone cannot approve bypassing policy evidence.
  await assert.rejects(verifyBackendManifest(warned,projectId,{verificationScope:"deep"}),e=>e.code==='APP_DATABASE_ACCESS_TEST_REQUIRED');
  const {AppDatabaseBinding}=await import('../server/models/AppDatabase.mongoose.ts');
  await AppDatabaseBinding.updateOne({projectId},{$set:{policyWarning:warned.policyWarning}});
  await verifyBackendManifest(warned,projectId,{verificationScope:"deep"});
  assert.equal((await runtimeQuery(projectId,{table:'workflow_records',action:'select'},null)).rows.length,0);
  pass('Exact server-approved RLS warning permits website verification while anonymous runtime policies remain enforced; a manifest alone cannot grant the waiver');
  const input = {
    expectedRevision: current.revision,
    actors: ["alice", "bob"],
    fixtures: [
      {
        name: "draft",
        table: "workflow_records",
        actor: "alice",
        values: {
          body: "Synthetic private",
          status: "draft",
          reviewer_id: { actor: "alice" },
        },
      },
      {
        name: "published",
        table: "workflow_records",
        actor: "alice",
        values: { body: "Synthetic public", status: "published" },
      },
      {
        name: "org",
        table: "recovery_orgs",
        actor: "alice",
        values: { name: "Synthetic organization" },
      },
      {
        name: "membership",
        table: "recovery_memberships",
        actor: "alice",
        values: { org_id: { fixture: "org" }, subject_id: { actor: "alice" } },
      },
    ],
    cases: [
      ...["recovery_orgs", "recovery_memberships"].flatMap((table) => [
        {
          name: `${table} author reads`,
          actor: "alice",
          query: {
            table,
            action: "select",
            filters: {
              id: { fixture: table === "recovery_orgs" ? "org" : "membership" },
            },
          },
          expected: { rowCount: 1 },
        },
        {
          name: `${table} authorized insert`,
          actor: "alice",
          query: {
            table,
            action: "insert",
            values:
              table === "recovery_orgs"
                ? { name: "Synthetic inserted organization" }
                : { org_id: { fixture: "org" }, subject_id: { actor: "bob" } },
          },
          expected: { rowCount: 1 },
        },
      ]),
      {
        name: "author reads draft",
        actor: "alice",
        query: {
          table: "workflow_records",
          action: "select",
          filters: { id: { fixture: "draft" } },
        },
        expected: { fixtures: ["draft"] },
      },
      {
        name: "outsider draft denied",
        actor: "bob",
        query: {
          table: "workflow_records",
          action: "select",
          filters: { id: { fixture: "draft" } },
        },
        expected: { denied: true },
      },
      {
        name: "anonymous draft denied",
        actor: null,
        query: {
          table: "workflow_records",
          action: "select",
          filters: { id: { fixture: "draft" } },
        },
        expected: { denied: true },
      },
      {
        name: "anonymous published allowed",
        actor: null,
        query: {
          table: "workflow_records",
          action: "select",
          filters: { id: { fixture: "published" } },
        },
        expected: { fixtures: ["published"] },
      },
      {
        name: "author creates",
        actor: "alice",
        query: {
          table: "workflow_records",
          action: "insert",
          values: { body: "Synthetic new" },
        },
        expected: { rowCount: 1 },
      },
      {
        name: "author updates",
        actor: "alice",
        query: {
          table: "workflow_records",
          action: "update",
          filters: { id: { fixture: "draft" } },
          values: { body: "Synthetic edit" },
        },
        expected: { rowCount: 1 },
      },
      {
        name: "outsider update denied",
        actor: "bob",
        query: {
          table: "workflow_records",
          action: "update",
          filters: { id: { fixture: "published" } },
          values: { body: "Stolen" },
        },
        expected: { denied: true },
      },
      {
        name: "author deletes",
        actor: "alice",
        query: {
          table: "workflow_records",
          action: "delete",
          filters: { id: { fixture: "draft" } },
        },
        expected: { rowCount: 1 },
      },
    ],
  };
  const fixtureFor = (table) =>
    table === "recovery_orgs"
      ? "org"
      : table === "recovery_memberships"
        ? "membership"
        : "draft";
  const valuesFor = (table, action) =>
    table === "recovery_orgs"
      ? { name: "Synthetic organization" }
      : table === "recovery_memberships"
        ? { org_id: { fixture: "org" }, subject_id: { actor: "alice" } }
        : { body: "Synthetic write" };
  for (const e of plan.expectations) {
    input.cases.push({
      name: `scenario ${e.table} ${e.actor} ${e.action}`,
      scenario: e.scenario,
      actor:
        e.actor === "anonymous" ? null : e.actor === "owner" ? "alice" : "bob",
      query: {
        table: e.table,
        action: e.action,
        ...(e.action === "insert"
          ? {}
          : { filters: { id: { fixture: fixtureFor(e.table) } } }),
        ...(["insert", "update"].includes(e.action)
          ? { values: valuesFor(e.table, e.action) }
          : {}),
      },
      expected: e.allowed ? { rowCount: 1 } : { denied: true },
    });
  }
  for (const t of definitions)
    for (const action of Object.keys(t.rules)) {
      if (
        !(t.permissions || ["select", "insert", "update", "delete"]).includes(
          action,
        )
      )
        continue;
      for (const actor of action === "insert" ? [null] : ["bob", null]) {
        if (
          input.cases.some(
            (c) =>
              c.query.table === t.name &&
              c.query.action === action &&
              c.actor === actor,
          )
        )
          continue;
        input.cases.push({
          name: `matrix ${t.name} ${action} ${actor || "anonymous"}`,
          actor,
          query: {
            table: t.name,
            action,
            ...(action === "insert"
              ? {}
              : { filters: { id: { fixture: fixtureFor(t.name) } } }),
            ...(["insert", "update"].includes(action)
              ? { values: valuesFor(t.name, action) }
              : {}),
          },
          expected: { denied: true },
        });
      }
    }
  const tester = tools.find((t) => t.name === "test_app_database_access");
  const {testPresetAccessEvidence}=await import('./test-preset-access-evidence.mjs');
  await testPresetAccessEvidence(projectId,current);
  assert.equal((await tester.execute(input)).passed, true);
  await verifyBackendManifest(manifest, projectId,{verificationScope:"deep"});
  assert.equal((await AppDatabaseBinding.findOne({projectId}).lean()).policyWarning,undefined);
  const wrong = structuredClone(input);
  wrong.cases.find((c) => c.name === "outsider draft denied").expected = {
    rowCount: 1,
  };
  assert.equal((await tester.execute(wrong)).passed, false);
  await assert.rejects(
    verifyBackendManifest(manifest, projectId,{verificationScope:"deep"}),
    (e) => e.code === "APP_DATABASE_ACCESS_TEST_REQUIRED",
  );
  assert.equal((await tester.execute(input)).passed, true);
  await verifyBackendManifest(manifest, projectId,{verificationScope:"deep"});
  assert.equal(
    (
      await runtimeQuery(
        projectId,
        { table: "workflow_records", action: "select" },
        { id: ownerId },
      )
    ).rows.length,
    1,
  );
  pass(
    "Actual advanced-policy tool fixtures cover all CRUD commands, rollback synthetic native-account links, gate build requirements, invalidate failures and permit corrected test reruns",
  );
  return { ...preserved, recoveryOrgId: recoveryOrg.id };
}
