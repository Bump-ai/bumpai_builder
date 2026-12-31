import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { inspectDatabaseQueries } from "../services/app-database/source-queries.js";
import { validateAccessContext } from "../services/app-database/access.js";
import { missingAccessTests } from "../services/app-database/access-tests.js";
import { validateDatabaseUiContract } from "../services/app-database/ui-contract.js";
import {
  accessBuildWarning,
  approvedAccessWarning,
} from "../services/app-database/access-warning.js";
const schema: any = {
  revision: 1,
  tables: [
    {
      name: "notes",
      access: "private",
      permissions: ["select", "insert", "update", "delete"],
      verified: true,
      columns: [
        { name: "id", type: "uuid", nullable: false },
        { name: "user_id", type: "text", nullable: false },
        {
          name: "created_at",
          type: "timestamp with time zone",
          nullable: false,
        },
        { name: "body", type: "text", nullable: false },
      ],
      writable: { insert: ["body"], update: ["body"] },
    },
  ],
};
const { applyUiResponse, mismatchPaths } = createRequire(import.meta.url)(
  "../agent/database-ui-journeys.js",
);
test("request mismatch diagnostics identify fields without leaking values or unknown field names", () => {
  const paths = mismatchPaths(
    { table: "notes", action: "insert", values: { body: "expected" } },
    {
      table: "notes",
      action: "insert",
      values: { body: "private-value", "private-key": "private-value" },
    },
  );
  assert.deepEqual(paths, ["values.body", "values.[unexpected field]"]);
  assert.ok(!JSON.stringify(paths).includes("private-"));
});
function stateContract(requests: any[]) {
  return validateDatabaseUiContract(
    {
      version: 1,
      actors: ["alice", "bob"],
      fixtures: [
        {
          name: "note",
          table: "notes",
          actor: "alice",
          values: { body: "Original" },
        },
      ],
      flows: [
        {
          name: "Owner changes state",
          actor: "alice",
          path: "/",
          requests,
          steps: [{ action: "visible", text: "Original" }],
        },
        {
          name: "Another actor starts fresh",
          actor: "bob",
          path: "/",
          requests: [{ query: { table: "notes", action: "select" }, rows: [] }],
          steps: [{ action: "visible", text: "Empty" }],
        },
      ],
    },
    "fixture",
    "http://localhost",
    schema,
    [],
  );
}
test("synthetic row state follows writes and repeated projected reads without changing fixture IDs", () => {
  const read = {
    query: { table: "notes", action: "select", columns: ["body"] },
    rows: ["note"],
    repeat: 2,
  };
  const c = stateContract([
    read,
    {
      query: { table: "notes", action: "insert", values: { body: "Inserted" } },
      rows: ["note"],
    },
    {
      query: {
        table: "notes",
        action: "update",
        filters: { id: { fixture: "note" } },
        values: { body: "Edited" },
      },
      rows: ["note"],
    },
    {
      query: {
        table: "notes",
        action: "delete",
        filters: { id: { fixture: "note" } },
      },
      rows: ["note"],
    },
  ]);
  const records = new Map(c.records.map((r) => [r.id, structuredClone(r)])),
    requests = c.flows[0].requests,
    id = c.records[0].id;
  assert.deepEqual(applyUiResponse(requests[0], records, c.clock).rows, [
    { body: "Original" },
  ]);
  assert.equal(applyUiResponse(requests[1], records, c.clock).rows[0].id, id);
  assert.equal(
    applyUiResponse(requests[2], records, c.clock).rows[0].body,
    "Edited",
  );
  assert.deepEqual(applyUiResponse(requests[0], records, c.clock).rows, [
    { body: "Edited" },
  ]);
  assert.deepEqual(applyUiResponse(requests[3], records, c.clock).rows, [
    { id },
  ]);
  assert.throws(
    () => applyUiResponse(requests[0], records, c.clock),
    /deleted synthetic/,
  );
  assert.equal(
    c.records[0].body,
    "Original",
    "another journey receives the unmodified blueprint",
  );
});
test("synthetic transaction results see earlier step updates and failure rolls back the entire scripted response", () => {
  const c = stateContract([
    {
      query: {
        action: "transaction",
        key: "synthetic-action-key",
        steps: [
          {
            table: "notes",
            action: "insert",
            values: { body: "Inserted" },
            expectedAffectedRows: 1,
          },
          {
            table: "notes",
            action: "update",
            filters: { id: { step: 0, field: "id" } },
            values: { body: "Edited" },
            expectedAffectedRows: 1,
          },
          {
            table: "notes",
            action: "select",
            filters: { id: { step: 0, field: "id" } },
          },
        ],
      },
      results: [["note"], ["note"], ["note"]],
    },
  ]);
  const records = new Map(c.records.map((r) => [r.id, structuredClone(r)])),
    request = c.flows[0].requests[0];
  const result = applyUiResponse(request, records, c.clock);
  assert.deepEqual(
    result.results.map((r: any) => r.rows[0].body),
    ["Inserted", "Edited", "Edited"],
  );
  const before = structuredClone([...records]),
    broken = structuredClone(request);
  broken.effects[0].action = "delete";
  assert.throws(
    () => applyUiResponse(broken, records, c.clock),
    /deleted synthetic/,
  );
  assert.deepEqual([...records], before);
});
const inspect = (code: string) =>
  inspectDatabaseQueries([{ path: "src/App.tsx", content: code }], schema);
test("actual SDK aliases, constants and dynamic filters cannot hide an invalid literal limit", () => {
  for (const code of [
    `import {database as db} from '@/integrations/bump-database/client'; db.select('notes',{limit:500,filters:{id:props.id}});`,
    `import * as sdk from './integrations/bump-database/client'; const opts={limit:500}; sdk.database.select('notes',opts);`,
    `import {database} from '@/integrations/bump-database/client'; const {select:read}=database; read('notes',{limit:0});`,
  ])
    assert.throws(() => inspect(code), /limit must be/);
  assert.throws(
    () =>
      inspect(
        `import {database} from '@/integrations/bump-database/client'; database.select('notes',{orderBy:'missing'});`,
      ),
    /column does not exist/,
  );
  assert.throws(
    () =>
      inspect(
        `import {database} from '@/integrations/bump-database/client'; database.update('notes',id,{user_id:user.id});`,
      ),
    /not writable/,
  );
});
test("source inspection respects lexical shadowing and never evaluates dynamic code", () => {
  const report = inspect(
    `import {database} from '@/integrations/bump-database/client'; function unrelated(database:any){database.select('missing',{limit:500});} database.select('notes',{filters:{id:user.id},limit:20}); database.query(makeQuery()); // database.select('notes',{limit:500})`,
  );
  assert.equal(report.checked, 1);
  assert.ok(report.dynamic >= 1);
  assert.throws(
    () =>
      inspect(
        `import {database} from '@/integrations/bump-database/client'; database.transaction([{table:'notes',action:'insert',values:{body:'x'},expectedAffectedRows:1},{table:'notes',action:'update',filters:{id:{step:2,field:'id'}},values:{body:'y'},expectedAffectedRows:1}],key);`,
      ),
    /earlier step/,
  );
  assert.equal(
    inspect(
      `import {query as run} from '@/integrations/bump-database/client'; run({table:'notes',action:'select',limit:10});`,
    ).checked,
    1,
  );
});
test("preset and advanced tables both require identity and every declared outcome", () => {
  const s = structuredClone(schema);
  s.accessReview = {
    expectations: [
      { table: "notes", actor: "anonymous", action: "select", allowed: false },
    ],
  };
  const missing = missingAccessTests(s, {
    coverage: [{ table: "notes", action: "select", passed: true }],
    identities: [
      { table: "notes", actor: "owner", action: "select", passed: true },
    ],
    scenarios: [],
  } as any);
  assert.ok(missing.includes("notes:select:other_member"));
  assert.ok(missing.includes("notes:insert:anonymous"));
  assert.ok(missing.includes("notes:select:anonymous:deny:"));
});
test("audience review rejects blanket access for related data and binds lifecycle check pairs", () => {
  const table: any = { name: "notes", access: "member_read", columns: [] };
  const expectations: any = [
    { table: "notes", actor: "anonymous", action: "select", allowed: false },
    {
      table: "notes",
      actor: "owner",
      action: "insert",
      allowed: true,
      scenario: "active parent",
    },
    {
      table: "notes",
      actor: "owner",
      action: "insert",
      allowed: false,
      scenario: "cancelled parent",
    },
  ];
  const context: any = {
    audiences: [
      {
        table: "notes",
        audience: "related",
        reason: "Only the subject and organizer need this activity.",
      },
    ],
    stateChecks: [
      {
        table: "notes",
        action: "insert",
        actor: "owner",
        allowedScenario: "active parent",
        deniedScenario: "cancelled parent",
      },
    ],
  };
  assert.throws(
    () => validateAccessContext([table], expectations, context),
    /lookup/,
  );
  assert.deepEqual(
    validateAccessContext([{ ...table, rules: {} }], expectations, context),
    context,
  );
  assert.throws(
    () =>
      validateAccessContext([{ ...table, rules: {} }], expectations, {
        ...context,
        stateChecks: [
          { ...context.stateChecks[0], deniedScenario: "invented" },
        ],
      }),
    /explicit denied expectation/,
  );
});

test("policy warnings require matching server-held approval and exact current contract", () => {
  const warning = accessBuildWarning(schema, ["notes:select:anonymous"]);
  assert.equal(approvedAccessWarning(undefined, warning, schema), false);
  assert.equal(
    approvedAccessWarning({ ...warning, failedRounds: 4 }, warning, schema),
    false,
  );
  assert.equal(approvedAccessWarning(warning, warning, schema), true);
  assert.equal(
    approvedAccessWarning(warning, warning, { ...schema, revision: 2 }),
    false,
  );
  const changed = structuredClone(schema);
  changed.tables[0].access = "public_read";
  assert.equal(approvedAccessWarning(warning, warning, changed), false);
});

test("UI contracts compile real queries, bind synthetic identities and require exercised nonempty data", () => {
  const input: any = {
    version: 1,
    actors: ["alice", "bob"],
    fixtures: [
      {
        name: "note",
        table: "notes",
        actor: "alice",
        values: { body: "Synthetic" },
      },
    ],
    flows: [
      {
        name: "Owner read",
        actor: "alice",
        path: "/#/notes/<fixture:note>",
        requests: [
          {
            query: { table: "notes", action: "select", limit: 20 },
            rows: ["note"],
          },
        ],
        steps: [{ action: "visible", text: "Synthetic" }],
      },
    ],
  };
  const contract = validateDatabaseUiContract(
    input,
    "fixture",
    "http://localhost",
    schema,
    [{ table: "notes", actions: ["select"] }],
  );
  assert.ok(contract.flows[0].requests[0].body.rows[0].user_id);
  assert.ok(!contract.flows[0].path.includes("<fixture:"));
  const bad = structuredClone(input);
  bad.flows[0].requests[0].query.limit = 500;
  assert.throws(
    () =>
      validateDatabaseUiContract(
        bad,
        "fixture",
        "http://localhost",
        schema,
        [],
      ),
    /limit of 1–100/,
  );
  const empty = structuredClone(input);
  empty.flows[0].requests[0].rows = [];
  assert.throws(
    () =>
      validateDatabaseUiContract(empty, "fixture", "http://localhost", schema, [
        { table: "notes", actions: ["select"] },
      ]),
    /nonempty read/,
  );
  const external = structuredClone(input);
  external.flows[0].path = "//example.com/";
  assert.throws(
    () =>
      validateDatabaseUiContract(
        external,
        "fixture",
        "http://localhost",
        schema,
        [],
      ),
    /relative/,
  );
  assert.throws(
    () =>
      validateDatabaseUiContract(input, "fixture", "http://localhost", schema, [
        { table: "notes", actions: ["select", "insert"] },
      ]),
    /successful UI insert/,
  );
});
