// Real PostgreSQL acceptance. Only randomly named bump_test_* databases/roles are removed.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { localEnvironment } from "./local-env.mjs";
Object.assign(process.env, localEnvironment());
process.env.BUMP_DATABASE_NAMESPACE = `bump_test_${randomBytes(3).toString("hex")}`;
const [{ Client }, postgres, schema, runtime, config, { validateAppSql }] =
  await Promise.all([
    import("pg"),
    import("../server/services/app-database/postgres.ts"),
    import("../server/services/app-database/schema.ts"),
    import("../server/services/app-database/runtime.ts"),
    import("../server/services/app-database/config.ts"),
    import("../server/services/app-database/sql.ts"),
  ]);
const projects = Array.from({ length: 8 }, () =>
  randomBytes(12).toString("hex"),
);
const replayProject = randomBytes(12).toString("hex");
let checks = 0;
function pass(name) {
  checks++;
  console.log(`PASS ${name}`);
}
const definitions = [
  {
    name: "notes",
    access: "private",
    columns: [{ name: "content", type: "text", nullable: false }],
  },
  {
    name: "announcements",
    access: "public_read",
    columns: [{ name: "title", type: "text", nullable: false }],
  },
];
try {
  for (const project of [...projects, replayProject])
    await postgres.provisionProjectDatabase(project);
  await postgres.provisionProjectDatabase(projects[0]);
  pass("Real isolated PostgreSQL databases and retryable provisioning");
  const {databaseOnlineHours, setDatabasePaused} = await import("../server/services/app-database/uptime.ts");
  await postgres.withProjectTransaction(projects[0], "owner", async client => {
    await client.query("UPDATE bump_internal.online_periods SET started_at=now()-interval '9 days'");
    await setDatabasePaused(client, true);
    await setDatabasePaused(client, true);
    const end = new Date(Date.now() + 1000);
    const week = new Date(end.getTime() - 7 * 86_400_000);
    const hours = await databaseOnlineHours(client, week, end);
    assert.ok(hours <= 168 && hours > 167.99);
    await setDatabasePaused(client, false);
    await setDatabasePaused(client, false);
    const periods = await client.query("SELECT count(*)::int AS total, count(*) FILTER (WHERE ended_at IS NULL)::int AS open FROM bump_internal.online_periods");
    assert.deepEqual(periods.rows[0], {total: 2, open: 1});
  }, undefined, false, "READ COMMITTED", "exclusive");
  pass("Database hours clip to seven days and retries preserve distinct online intervals");
  const first = await schema.applyDatabaseMigration(
    projects[0],
    definitions,
    0,
  );
  assert.equal(first.revision, 1);
  assert.ok(first.tables.every((table) => table.verified));
  assert.equal(
    (await schema.applyDatabaseMigration(projects[0], definitions, 0)).revision,
    1,
  );
  await schema.applyDatabaseMigration(projects[1], definitions, 0);
  pass("Transactional table creation, grants, RLS and idempotent migrations");
  const { materializeDrizzleMigrations } = await import("../server/services/app-database/drizzle-migrations.ts");
  const mirror = new Map();
  const runner = {
    listFiles: async () => [...mirror.keys()],
    readFile: async (_, path) => mirror.get(path),
    writeFile: async (_, path, contents) => { mirror.set(path, contents); },
  };
  const exported = await materializeDrizzleMigrations("fixture", projects[0], runner);
  assert.equal(exported.complete, true);
  const journal = JSON.parse(mirror.get("drizzle/migrations/meta/_journal.json"));
  assert.equal(journal.entries.length, 1, "retrying an applied migration cannot duplicate the journal entry");
  const recorded = mirror.get("drizzle/migrations/" + journal.entries[0].tag + ".sql");
  assert.match(recorded, /CREATE TABLE app\."notes"/);
  assert.match(recorded, /CREATE POLICY/);
  const previousRoles = config.projectNames(projects[0]);
  const targetRoles = config.projectNames(replayProject);
  let replay = recorded;
  for (const role of ["manager", "runtime"]) {
    replay = replay.replaceAll(config.quoteIdentifier(previousRoles[role]), config.quoteIdentifier(targetRoles[role]));
  }
  await postgres.withProjectTransaction(replayProject, "owner", async client => {
    for (const statement of replay.split("--> statement-breakpoint")) await client.query(statement);
    const row = (await client.query("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='app.notes'::regclass")).rows[0];
    assert.equal(row.relrowsecurity && row.relforcerowsecurity, true);
  });
  pass("Committed Drizzle SQL and journal replay with managed RLS on a freshly provisioned database");
  const alice = { id: randomBytes(12).toString("hex") },
    bob = { id: randomBytes(12).toString("hex") };
  const inserted = await runtime.runtimeQuery(
    projects[0],
    { table: "notes", action: "insert", values: { content: "Alice private" } },
    alice,
  );
  const id = inserted.rows[0].id;
  assert.equal(inserted.rows[0].user_id, alice.id);
  assert.equal(
    (
      await runtime.runtimeQuery(
        projects[0],
        { table: "notes", action: "select" },
        alice,
      )
    ).rows.length,
    1,
  );
  assert.equal(
    (
      await runtime.runtimeQuery(
        projects[0],
        { table: "notes", action: "select" },
        bob,
      )
    ).rows.length,
    0,
  );
  assert.equal(
    (
      await runtime.runtimeQuery(projects[0], {
        table: "notes",
        action: "select",
      })
    ).rows.length,
    0,
  );
  assert.equal(
    (
      await runtime.runtimeQuery(
        projects[1],
        { table: "notes", action: "select" },
        alice,
      )
    ).rows.length,
    0,
  );
  pass(
    "Native text user IDs, default ownership, two-user, anonymous and cross-project isolation",
  );
  assert.equal(
    (
      await runtime.runtimeQuery(
        projects[0],
        {
          table: "notes",
          action: "update",
          filters: { id },
          values: { content: "Stolen" },
        },
        bob,
      )
    ).rowCount,
    0,
  );
  await assert.rejects(
    runtime.runtimeQuery(
      projects[0],
      {
        table: "notes",
        action: "insert",
        values: { content: "Stolen", user_id: bob.id },
      },
      alice,
    ),
  );
  assert.equal(
    (
      await runtime.runtimeQuery(
        projects[0],
        { table: "notes", action: "delete", filters: { id } },
        bob,
      )
    ).rowCount,
    0,
  );
  pass("Cross-user writes and ownership reassignment rejected");
  await runtime.runtimeQuery(
    projects[0],
    {
      table: "announcements",
      action: "insert",
      values: { title: "Public content" },
    },
    alice,
  );
  assert.equal(
    (
      await runtime.runtimeQuery(projects[0], {
        table: "announcements",
        action: "select",
      })
    ).rows.length,
    1,
  );
  await assert.rejects(
    runtime.runtimeQuery(projects[0], {
      table: "announcements",
      action: "insert",
      values: { title: "Anonymous write" },
    }),
  );
  pass("Public reads and authenticated owner writes");
  const read = await postgres.executeAppSql(
    projects[0],
    { sql: "SELECT content FROM app.notes WHERE id=$1", parameters: [id] },
    "read",
    "test-owner",
  );
  assert.equal(read.rows[0].content, "Alice private");
  assert.equal(
    (
      await postgres.executeAppSql(
        projects[0],
        { sql: "SELECT count(*) AS total FROM app.notes" },
        "read",
        "test-owner",
      )
    ).rows[0].total,
    "1",
  );
  const mutation = {
    sql: "UPDATE app.notes SET content=$1 WHERE id=$2 RETURNING id",
    parameters: ["Changed once", id],
    expectedAffectedRows: 1,
  };
  await postgres.executeAppSql(
    projects[0],
    mutation,
    "write",
    "test-owner",
    "test-operation-1",
  );
  await postgres.executeAppSql(
    projects[0],
    mutation,
    "write",
    "test-owner",
    "test-operation-1",
  );
  await assert.rejects(
    postgres.executeAppSql(
      projects[0],
      { ...mutation, parameters: ["Mismatch", id] },
      "write",
      "test-owner",
      "test-operation-1",
    ),
  );
  await assert.rejects(
    postgres.executeAppSql(
      projects[0],
      { ...mutation, parameters: ["Rolled back", id], expectedAffectedRows: 2 },
      "write",
      "test-owner",
      "test-operation-2",
    ),
  );
  assert.equal(
    (
      await runtime.runtimeQuery(
        projects[0],
        { table: "notes", action: "select" },
        alice,
      )
    ).rows[0].content,
    "Changed once",
  );
  pass(
    "Agent parameterized SQL reads/writes, aggregates, retry deduplication and rollback",
  );
  const grid = await import("../server/services/app-database/grid.ts");
  const gridOwner = randomBytes(12).toString("hex");
  await postgres.withProjectTransaction(projects[0], "manager", (client) =>
    client.query(
      "INSERT INTO app.notes(content,user_id) SELECT 'Grid_'||lpad(n::text,2,'0'),$1 FROM generate_series(1,64) n",
      [gridOwner],
    ),
  );
  await postgres.withProjectTransaction(projects[0], "manager", (client) =>
    client.query(
      "INSERT INTO app.notes(content,user_id) VALUES('GridX01',$1)",
      [gridOwner],
    ),
  );
  const selection = {
    perPage: 25,
    orderBy: "content",
    descending: false,
    filters: [{ column: "content", operator: "contains", value: "Grid_" }],
  };
  const pageOne = await grid.readGrid(projects[0], "notes", selection),
    pageThree = await grid.readGrid(projects[0], "notes", {
      ...selection,
      page: 3,
    });
  assert.equal(pageOne.total, 64);
  assert.equal(pageOne.rows.length, 25);
  assert.equal(pageOne.rows[0].content, "Grid_01");
  assert.equal(pageThree.rows.length, 14);
  const csv = await grid.exportGrid(projects[0], "notes", {
    ...selection,
    columns: ["content"],
  });
  assert.equal(csv.rowCount, 64);
  assert.equal(csv.csv.split("\r\n").length, 65);
  await assert.rejects(
    grid.readGrid(projects[0], "notes", {
      ...selection,
      filters: [
        { column: "content", operator: "contains", value: { unsafe: true } },
      ],
    }),
  );
  pass(
    "Real filtered management pagination, escaped wildcard matching and complete filtered CSV export",
  );
  for (const sql of [
    "SELECT * FROM auth.users",
    "SELECT * FROM pg_catalog.pg_authid",
    "SELECT pg_sleep(10) FROM app.notes",
    "SELECT set_config('role','postgres',true) FROM app.notes",
    "SELECT * FROM app.notes; DELETE FROM app.notes",
    "WITH gone AS (DELETE FROM app.notes RETURNING *) SELECT * FROM gone",
    "SELECT * INTO app.stolen FROM app.notes",
    "SELECT * FROM app.notes FOR UPDATE",
    "SELECT 'x'::regclass FROM app.notes",
    "DELETE FROM app.notes",
  ]) {
    assert.throws(
      () => validateAppSql(sql, sql.startsWith("DELETE") ? "write" : "read"),
      undefined,
      sql,
    );
  }
  pass(
    "Administrative SQL, secret tables, side effects, multiple statements and unsafe constructs rejected",
  );
  await assert.rejects(
    schema.applyDatabaseMigration(
      projects[0],
      [{ ...definitions[0], access: "public_read" }],
      1,
    ),
  );
  await assert.rejects(
    schema.applyDatabaseMigration(
      projects[0],
      [
        {
          ...definitions[0],
          columns: [
            ...definitions[0].columns,
            { name: "required", type: "text", nullable: false },
          ],
        },
      ],
      1,
    ),
  );
  await assert.rejects(
    schema.applyDatabaseMigration(projects[0], definitions, 99),
  );
  pass("Incompatible changes and stale schema revisions rejected");
  const messages = {
    name: "messages",
    access: "private",
    permissions: ["select", "insert"],
    indexes: [
      { name: "owner_content", columns: ["user_id", "content"], unique: true },
    ],
    columns: [{ name: "content", type: "text", nullable: false }],
  };
  const policySchema = await schema.applyDatabaseMigration(
    projects[1],
    [messages],
    1,
  );
  assert.equal(
    policySchema.tables.find((table) => table.name === "messages").policies
      .length,
    3,
  );
  const message = await runtime.runtimeQuery(
    projects[1],
    {
      table: "messages",
      action: "insert",
      values: { content: "Once per member" },
    },
    alice,
  );
  await assert.rejects(
    runtime.runtimeQuery(
      projects[1],
      {
        table: "messages",
        action: "insert",
        values: { content: "Once per member" },
      },
      alice,
    ),
  );
  assert.equal(
    (
      await runtime.runtimeQuery(
        projects[1],
        {
          table: "messages",
          action: "delete",
          filters: { id: message.rows[0].id },
        },
        alice,
      )
    ).rowCount,
    0,
  );
  assert.equal(
    (
      await runtime.runtimeQuery(
        projects[1],
        {
          table: "messages",
          action: "update",
          filters: { id: message.rows[0].id },
          values: { content: "Denied" },
        },
        alice,
      )
    ).rowCount,
    0,
  );
  await schema.applyDatabaseMigration(
    projects[1],
    [{ ...messages, permissions: [] }],
    2,
  );
  assert.equal(
    (
      await runtime.runtimeQuery(
        projects[1],
        { table: "messages", action: "select" },
        alice,
      )
    ).rows.length,
    0,
  );
  const closed = await schema.applyDatabaseMigration(
    projects[1],
    [
      {
        name: "messages",
        access: "private",
        columns: [
          ...messages.columns,
          { name: "extra", type: "text", nullable: true },
        ],
      },
    ],
    3,
  );
  assert.deepEqual(
    closed.tables.find((table) => table.name === "messages").permissions,
    [],
  );
  assert.equal(
    closed.tables.find((table) => table.name === "messages").indexes.length,
    1,
  );
  pass(
    "Managed command-specific RLS, unique compound indexes and preservation of explicitly closed permissions",
  );
  const views = await schema.applyDatabaseMigration(
    projects[0],
    [{ ...definitions[0], name: "note_summary", viewOf: "notes" }],
    1,
  );
  assert.equal(
    views.tables.find((table) => table.name === "note_summary").verified,
    true,
  );
  assert.equal(
    (
      await runtime.runtimeQuery(
        projects[0],
        { table: "note_summary", action: "select" },
        alice,
      )
    ).rows.length,
    1,
  );
  assert.equal(
    (
      await runtime.runtimeQuery(
        projects[0],
        { table: "note_summary", action: "select" },
        bob,
      )
    ).rows.length,
    0,
  );
  await assert.rejects(
    runtime.runtimeQuery(
      projects[0],
      {
        table: "note_summary",
        action: "update",
        filters: { id },
        values: { content: "Denied" },
      },
      alice,
    ),
  );
  await assert.rejects(
    postgres.executeAppSql(
      projects[0],
      {
        sql: "UPDATE app.note_summary SET content=$1 WHERE id=$2",
        parameters: ["Denied", id],
        expectedAffectedRows: 1,
      },
      "write",
      "test-owner",
      "view-write-denied",
    ),
  );
  await postgres.withProjectTransaction(projects[0], "owner", (client) =>
    client.query("ALTER VIEW app.note_summary SET (security_invoker=false)"),
  );
  await assert.rejects(schema.assertDatabaseVerified(projects[0]));
  await postgres.withProjectTransaction(projects[0], "owner", (client) =>
    client.query("ALTER VIEW app.note_summary SET (security_invoker=true)"),
  );
  pass(
    "Verified read-only security-invoker views retain two-user RLS and fail closed on privilege drift",
  );
  const refTables = [
    {
      name: "comments",
      access: "private",
      columns: [
        {
          name: "note_id",
          type: "uuid",
          nullable: false,
          references: { table: "notes", column: "id", onDelete: "restrict" },
        },
        { name: "content", type: "text", nullable: false },
      ],
    },
    {
      name: "cascade_comments",
      access: "private",
      columns: [
        {
          name: "note_id",
          type: "uuid",
          nullable: false,
          references: { table: "notes", column: "id", onDelete: "cascade" },
        },
      ],
    },
  ];
  const related = await schema.applyDatabaseMigration(
    projects[0],
    refTables,
    2,
  );
  assert.ok(related.tables.every((table) => table.verified));
  const child = await runtime.runtimeQuery(
    projects[0],
    {
      table: "comments",
      action: "insert",
      values: { note_id: id, content: "Owned relationship" },
    },
    alice,
  );
  await assert.rejects(
    runtime.runtimeQuery(
      projects[0],
      {
        table: "comments",
        action: "insert",
        values: { note_id: id, content: "Cross-owner reference" },
      },
      bob,
    ),
  );
  await assert.rejects(
    runtime.runtimeQuery(
      projects[0],
      { table: "notes", action: "delete", filters: { id } },
      alice,
    ),
  );
  const parent = await runtime.runtimeQuery(
    projects[0],
    { table: "notes", action: "insert", values: { content: "Cascade parent" } },
    alice,
  );
  const cascade = await runtime.runtimeQuery(
    projects[0],
    {
      table: "cascade_comments",
      action: "insert",
      values: { note_id: parent.rows[0].id },
    },
    alice,
  );
  assert.equal(
    (
      await runtime.runtimeQuery(
        projects[0],
        {
          table: "notes",
          action: "delete",
          filters: { id: parent.rows[0].id },
        },
        alice,
      )
    ).rowCount,
    1,
  );
  assert.equal(
    (
      await runtime.runtimeQuery(
        projects[0],
        {
          table: "cascade_comments",
          action: "select",
          filters: { id: cascade.rows[0].id },
        },
        alice,
      )
    ).rows.length,
    0,
  );
  const { dependencyOrder } = await import(
    "../server/services/app-database/relationships.ts"
  );
  assert.ok(
    dependencyOrder([...refTables, definitions[0]]).findIndex(
      (table) => table.name === "notes",
    ) <
      dependencyOrder([...refTables, definitions[0]]).findIndex(
        (table) => table.name === "comments",
      ),
  );
  await assert.rejects(
    schema.applyDatabaseMigration(
      projects[0],
      [
        {
          name: "cycle",
          access: "private",
          columns: [
            {
              name: "parent_id",
              type: "uuid",
              nullable: true,
              references: { table: "cycle", column: "id" },
            },
          ],
        },
      ],
      3,
    ),
  );
  pass(
    "Real same-owner foreign keys reject cross-user links, enforce restrict/cascade and support dependency-ordered recovery",
  );
  for (const project of projects.slice(2))
    await schema.applyDatabaseMigration(project, definitions, 0);
  const loadStart = performance.now();
  await Promise.all(
    projects.map(async (project, index) => {
      const identity = { id: randomBytes(12).toString("hex") };
      await runtime.runtimeQuery(
        project,
        {
          table: "notes",
          action: "insert",
          values: { content: `Parallel project ${index}` },
        },
        identity,
      );
      const records = await runtime.runtimeQuery(
        project,
        { table: "notes", action: "select" },
        identity,
      );
      assert.equal(records.rows.length, 1);
      assert.equal(records.rows[0].content, `Parallel project ${index}`);
    }),
  );
  pass(
    `Eight isolated projects complete concurrent real CRUD (${Math.round(performance.now() - loadStart)} ms; local fixture, not a production throughput guarantee)`,
  );
  const { testDatabaseSharing } = await import(
    "./test-app-database-sharing.mjs"
  );
  await testDatabaseSharing(projects[2], projects[3], pass);
  const { testDatabaseUpgrades, testDatabaseMetadataUpgrades } = await import(
    "./test-database-upgrades.mjs"
  );
  await testDatabaseUpgrades(projects[4], pass);
  await testDatabaseMetadataUpgrades(projects[5], pass);
  const { testDatabaseIntegrity } = await import(
    "./test-database-integrity.mjs"
  );
  await testDatabaseIntegrity(projects[6], pass);
  const {testDatabaseAudiences}=await import('./test-database-audiences.mjs');
  await testDatabaseAudiences(projects[7],pass);
  await postgres.withProjectTransaction(projects[0], "owner", (client) =>
    client.query("ALTER TABLE app.notes DISABLE ROW LEVEL SECURITY"),
  );
  await assert.rejects(
    runtime.runtimeQuery(
      projects[0],
      { table: "notes", action: "select" },
      bob,
    ),
  );
  pass("Live RLS drift fails closed before runtime access");
  console.log(`Completed ${checks} real PostgreSQL acceptance groups.`);
} finally {
  await postgres.closeDatabasePools();
  const control = new Client({
    connectionString: process.env.BUMP_DATABASE_ADMIN_URL,
  });
  await control.connect();
  try {
    for (const project of [...projects, replayProject]) {
      const names = config.projectNames(project);
      assert.match(names.database, /^bump_test_[a-f0-9]{6}_[a-f0-9]{24}$/);
      await control.query(
        `DROP DATABASE IF EXISTS ${config.quoteIdentifier(names.database)} WITH (FORCE)`,
      );
      for (const role of [
        names.runtime,
        names.manager,
        names.auth,
        names.owner,
      ])
        await control.query(
          `DROP ROLE IF EXISTS ${config.quoteIdentifier(role)}`,
        );
    }
  } finally {
    await control.end();
  }
}
