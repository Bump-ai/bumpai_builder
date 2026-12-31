import test from "node:test";
import assert from "node:assert/strict";
import { parseTableDefinitions } from "../services/app-database/schema.js";
import {
  compileRule,
  validatePolicyGraph,
  mayReadAnonymously,
} from "../services/app-database/policies.js";
import {
  normalizePolicy,
  validateAccessRelationships,
  validateAccessExpectations,
} from "../services/app-database/access.js";
import { compileQuery } from "../services/app-database/query.js";
import { databaseCapabilities } from "../services/app-database/capabilities.js";
import { assertFunctionDataScopes } from "../services/app-functions/data-broker.js";
import { missingAccessTests } from "../services/app-database/access-tests.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { createAppDatabaseTools } from "../tools/AppDatabaseTools.js";
import { toolParameterSchema } from "../tools/toolParameterSchema.js";
import { recoveryMigrationBatches } from "../services/app-database/recovery-schema.js";
import { assertPreservedTableRelationships } from "../services/app-database/account-recovery.js";
const base = {
  name: "records",
  access: "private" as const,
  columns: [
    { name: "title", type: "text" as const, nullable: false },
    { name: "amount", type: "integer" as const, nullable: false },
  ],
};
test("anonymous origin eligibility follows conditional policies without granting member or private access", () => {
  const conditional = parseTableDefinitions([
    {
      ...base,
      rules: {
        select: {
          op: "any",
          rules: [
            { op: "owner" },
            { op: "eq", column: "title", value: "published" },
          ],
        },
      },
    },
  ]);
  assert.equal(mayReadAnonymously(conditional[0], conditional), true);
  for (const select of [
    { op: "member" },
    { op: "deny" },
    { op: "eq", column: "user_id", value: { claim: "uid" } },
    {
      op: "all",
      rules: [
        { op: "member" },
        { op: "eq", column: "title", value: "published" },
      ],
    },
  ]) {
    const tables = parseTableDefinitions([{ ...base, rules: { select } }]);
    assert.equal(mayReadAnonymously(tables[0], tables), false);
  }
  const privateTables = parseTableDefinitions([base]);
  assert.equal(mayReadAnonymously(privateTables[0], privateTables), false);
});
test("expanded authorization graphs reject exponential plans even when individual policies are small", () => {
  const definitions: any[] = [];
  for (let i = 0; i < 9; i++)
    definitions.push({
      name: `level_${i}`,
      access: "private",
      permissions: ["select"],
      columns: [{ name: "label", type: "text", nullable: false }],
      rules: {
        select:
          i === 0
            ? { op: "owner" }
            : {
                op: "any",
                rules: [0, 1].map(() => ({
                  op: "exists",
                  table: `level_${i - 1}`,
                  matches: [{ column: "user_id", source: "uid" }],
                })),
              },
      },
    });
  assert.throws(
    () =>
      validatePolicyGraph(
        definitions.flatMap((d) => parseTableDefinitions([d])),
      ),
    /budget/,
  );
});
const fake: any = {
  revision: 1,
  tables: [
    {
      ...base,
      verified: true,
      policies: [],
      approximateRows: 0,
      columns: [
        { name: "id", type: "uuid", nullable: false },
        {
          name: "created_at",
          type: "timestamp with time zone",
          nullable: false,
        },
        { name: "user_id", type: "text", nullable: false },
        { name: "title", type: "text", nullable: false },
        { name: "amount", type: "integer", nullable: false },
      ],
    },
  ],
};
test("model-facing database tool schemas preserve advanced rule trees, defaults, native references and writable fields", () => {
  const definition = createAppDatabaseTools(
    `project-${"a".repeat(24)}`,
    "fixture-owner",
  )
    .find((t) => t.name === "plan_app_database_access")!
    .toGeminiFunction();
  const input = {
    expectedRevision: 0,
    purpose:
      "Organization records with explicit native grants and protected fields.",
    tables: [
      {
        ...base,
        columns: [
          {
            name: "status",
            type: "text",
            nullable: false,
            default: "draft",
            allowedValues: ["draft", "published"],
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
            op: "all",
            rules: [
              { op: "member" },
              { op: "eq", column: "subject_id", value: { claim: "uid" } },
            ],
          },
        },
        writable: { insert: ["status", "subject_id"], update: ["status"] },
      },
    ],
    expectations: [],
    context: {audiences:[{table:'records',audience:'owner',reason:'Records belong to the signed-in subject.'}],stateChecks:[]},
  };
  assert.deepEqual(
    toolParameterSchema(
      definition.parameters as Parameters<typeof toolParameterSchema>[0],
    ).parse(input),
    input,
  );
});

test("structured policies reject unsupported grammar, injection identifiers, wrong types and unbounded shapes", () => {
  for (const rules of [
    { select: { op: "sql", sql: "true" } },
    {
      select: { op: "eq", column: "title; DROP TABLE app.records", value: "x" },
    },
    { select: { op: "eq", column: "amount", value: "admin" } },
    { select: { op: "eq", column: "amount", value: { claim: "uid" } } },
    { select: { op: "in", column: "title", value: [] } },
    { select: { op: "all", rules: [] } },
    { update: { using: { op: "owner" } } },
    { select: { op: "eq", column: "title", value: "x", extra: true } },
  ])
    assert.throws(() => parseTableDefinitions([{ ...base, rules }]));
  let nested: any = { op: "owner" };
  for (let i = 0; i < 7; i++) nested = { op: "all", rules: [nested] };
  assert.throws(() =>
    parseTableDefinitions([{ ...base, rules: { select: nested } }]),
  );
  const table = parseTableDefinitions([
    {
      ...base,
      rules: {
        select: { op: "eq", column: "title", value: "O'Reilly (A) OR true --" },
      },
    },
  ])[0];
  assert.match(compileRule(table.rules!.select, table), /O''Reilly/);
});
test("catalog normalization preserves literal case, whitespace, boolean grouping and rejects changed branches", () => {
  assert.equal(
    normalizePolicy(
      "((auth.uid() = user_id) AND current_setting('bump.user_kind'::text,true)='member'::text)",
    ),
    normalizePolicy(
      "auth.uid()=user_id AND current_setting('bump.user_kind',true)='member'",
    ),
  );
  assert.notEqual(
    normalizePolicy("status='admin'"),
    normalizePolicy("status='ADMIN'"),
  );
  assert.notEqual(
    normalizePolicy("status='a b'"),
    normalizePolicy("status='ab'"),
  );
  assert.notEqual(
    normalizePolicy("amount=1.5"),
    normalizePolicy("amount=(1.5::integer)"),
  );
  assert.notEqual(
    normalizePolicy("(a AND b) OR c"),
    normalizePolicy("a AND (b OR c)"),
  );
  assert.equal(
    normalizePolicy("(a AND b) AND c"),
    normalizePolicy("a AND (b AND c)"),
  );
});
test("advanced intent includes explicit membership/state scenarios and permits collaborator/outsider matrices", () => {
  const tables = parseTableDefinitions([
    { ...base, rules: { select: { op: "member" } } },
  ]);
  const expectations: any = [
    ["owner", "select", true],
    ["other_member", "select", true],
    ["anonymous", "select", false],
    ["other_member", "update", false],
  ].map(([actor, action, allowed]) => ({
    table: "records",
    actor,
    action,
    allowed,
  }));
  assert.throws(
    () => validateAccessExpectations(tables, expectations),
    /scenario/,
  );
  const contextual = expectations.map((e: any) => ({
    ...e,
    scenario: "Member of organization A; draft record in organization A",
  }));
  contextual.push({
    table: "records",
    actor: "other_member",
    action: "select",
    allowed: false,
    scenario: "Outsider from organization B; draft record in organization A",
  });
  assert.equal(validateAccessExpectations(tables, contextual).length, 5);
});
test("policy lookups reject recursive dependencies and self-issued role tables", () => {
  const lookup = {
    op: "exists",
    table: "grants",
    matches: [{ column: "subject", source: "uid" }],
  } as const;
  const records = { ...base, rules: { select: lookup } };
  const grants = {
    name: "grants",
    access: "private",
    columns: [{ name: "subject", type: "text", nullable: false }],
  };
  assert.throws(
    () => validateAccessRelationships(parseTableDefinitions([records, grants])),
    /privilege escalation/,
  );
  const closed = parseTableDefinitions([
    records,
    {
      ...grants,
      permissions: ["select"],
      rules: {
        select: { op: "eq", column: "subject", value: { claim: "uid" } },
      },
    },
  ]);
  assert.doesNotThrow(() => validatePolicyGraph(closed));
  const cyclic = parseTableDefinitions([
    { ...base, rules: { select: lookup } },
    {
      ...grants,
      rules: {
        select: {
          op: "exists",
          table: "records",
          matches: [{ column: "user_id", source: "uid" }],
        },
      },
    },
  ]);
  assert.throws(() => validatePolicyGraph(cyclic), /Recursive/);
});
test("command-aware policy dependencies allow safe grant writes while rejecting recursive SELECTs and unreviewed reference-only links", () => {
  const roots: any = {
    name: "organizations",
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
    },
  };
  const memberships: any = {
    name: "memberships",
    access: "private",
    columns: [
      {
        name: "org_id",
        type: "uuid",
        nullable: false,
        references: {
          table: "organizations",
          column: "id",
          scope: "reference",
        },
      },
      { name: "subject_id", type: "text", nullable: false },
    ],
    rules: {
      select: { op: "eq", column: "subject_id", value: { claim: "uid" } },
      insert: {
        op: "exists",
        table: "organizations",
        matches: [
          { column: "id", source: "row", field: "org_id" },
          { column: "user_id", source: "uid" },
        ],
      },
    },
  };
  assert.doesNotThrow(() =>
    validateAccessRelationships(parseTableDefinitions([roots, memberships])),
  );
  assert.throws(() =>
    validateAccessRelationships(
      parseTableDefinitions([roots, { ...memberships, rules: undefined }]),
    ),
  );
});
test("typed defaults/ranges/enums and writable fields reject contradictory or privileged definitions", () => {
  assert.doesNotThrow(() =>
    parseTableDefinitions([
      {
        ...base,
        columns: [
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
            minimum: 0,
            maximum: 100,
            default: 0,
          },
        ],
        writable: { insert: ["status", "amount"], update: ["status"] },
      },
    ]),
  );
  for (const column of [
    { name: "bad", type: "integer", nullable: false, default: "string" },
    { name: "bad", type: "integer", nullable: false, minimum: 10, maximum: 2 },
    {
      name: "bad",
      type: "text",
      nullable: false,
      default: "private",
      allowedValues: ["public"],
    },
    {
      name: "bad",
      type: "timestamp",
      nullable: false,
      default: { sql: "now()" },
    },
    { name: "bad", type: "text", nullable: true, minimum: 2 },
  ])
    assert.throws(() =>
      parseTableDefinitions([{ ...base, columns: [column] }]),
    );
  assert.throws(() =>
    parseTableDefinitions([
      { ...base, writable: { insert: ["user_id"], update: [] } },
    ]),
  );
  assert.throws(() =>
    parseTableDefinitions([
      { ...base, viewOf: "other", rules: { select: { op: "public" } } },
    ]),
  );
});
test("optional and required native account references preserve declared semantics and reject static identity defaults", () => {
  assert.doesNotThrow(() =>
    parseTableDefinitions([
      {
        ...base,
        columns: [
          {
            name: "subject_id",
            type: "text",
            nullable: false,
            accountReference: { onDelete: "restrict" },
          },
        ],
      },
    ]),
  );
  assert.throws(() =>
    parseTableDefinitions([
      {
        ...base,
        columns: [
          {
            name: "subject_id",
            type: "text",
            nullable: false,
            accountReference: true,
          },
        ],
      },
    ]),
  );
  assert.throws(() =>
    parseTableDefinitions([
      {
        ...base,
        columns: [
          {
            name: "subject_id",
            type: "text",
            nullable: true,
            accountReference: true,
            default: "a".repeat(24),
          },
        ],
      },
    ]),
  );
});
test("recovery batches keep valid policy/foreign-key components together without widening public migration limits", () => {
  const tables: any = [
    {
      ...base,
      name: "organizations",
      rules: {
        select: {
          op: "exists",
          table: "memberships",
          matches: [{ column: "subject", source: "uid" }],
        },
      },
    },
    {
      ...base,
      name: "memberships",
      columns: [
        {
          name: "org_id",
          type: "uuid",
          nullable: false,
          references: {
            table: "organizations",
            column: "id",
            scope: "reference",
          },
        },
      ],
    },
  ];
  const batches = recoveryMigrationBatches(tables);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 2);
  const large: any = Array.from({ length: 9 }, (_, i) => ({
    ...base,
    name: `linked_${i}`,
    rules: {
      select: {
        op: "exists",
        table: `linked_${(i + 1) % 9}`,
        matches: [{ column: "user_id", source: "uid" }],
      },
    },
  }));
  assert.throws(() => recoveryMigrationBatches(large), /migration budget/);
  assert.throws(
    () =>
      assertPreservedTableRelationships(
        [
          {
            ...base,
            name: "newer",
            columns: [
              {
                name: "record_id",
                type: "uuid",
                nullable: false,
                references: { table: "records", column: "id" },
              },
            ],
          },
        ],
        [base],
      ),
    /Newer table/,
  );
});
test("runtime query compiler parameterizes nested predicates and escaped text without weakening writes", () => {
  const hostile = "%' OR 1=1 --";
  const result = compileQuery(
    {
      table: "records",
      action: "select",
      columns: ["id", "title"],
      where: {
        op: "or",
        conditions: [
          { column: "title", op: "contains", value: hostile },
          { column: "amount", op: "gte", value: 3 },
        ],
      },
    },
    fake,
  );
  assert.equal(result.sql.includes(hostile), false);
  assert.ok(result.params.includes("%\\%' OR 1=1 --%"));
  for (const input of [
    { table: "records", action: "select", columns: ["password"] },
    {
      table: "records",
      action: "select",
      order: [{ column: "id", descending: "yes" }],
    },
    {
      table: "records",
      action: "select",
      aggregate: { metrics: [{ name: "total", op: "sum", column: "title" }] },
    },
    {
      table: "records",
      action: "select",
      where: { column: "id", op: "in", value: Array(51).fill("x") },
    },
    {
      table: "records",
      action: "update",
      values: { title: "bad" },
      where: { column: "id", op: "eq", value: "x" },
    },
    {
      table: "records",
      action: "select",
      after: { created_at: null, id: "x" },
    },
    {
      table: "records",
      action: "insert",
      values: { user_id: "a".repeat(24), title: "bad" },
    },
  ])
    assert.throws(() => compileQuery(input as any, fake));
});
test("function transaction scopes include every step and every nested relationship", () => {
  const scopes: any = [{ table: "records", actions: ["select", "insert"] }];
  assert.doesNotThrow(() =>
    assertFunctionDataScopes(scopes, {
      action: "transaction",
      key: "a".repeat(16),
      steps: [
        { table: "records", action: "select" },
        {
          table: "records",
          action: "insert",
          values: { title: "x" },
          expectedAffectedRows: 1,
        },
      ],
    }),
  );
  assert.throws(
    () =>
      assertFunctionDataScopes(scopes, {
        action: "transaction",
        key: "a".repeat(16),
        steps: [
          { table: "records", action: "select" },
          { table: "auth", action: "select" },
        ],
      }),
    /every requested/,
  );
  assert.throws(
    () =>
      assertFunctionDataScopes(scopes, {
        table: "records",
        action: "select",
        include: [
          { name: "private", table: "secret_records", foreignKey: "record_id" },
        ],
      }),
    /every requested/,
  );
  assert.throws(() =>
    assertFunctionDataScopes(scopes, {
      table: "records",
      action: "select",
      include: [null],
    } as any),
  );
});
test("advanced build evidence is required per configured command and focused capability output stays separate", () => {
  const schema: any = {
    ...fake,
    tables: [
      {
        ...fake.tables[0],
        permissions:['select','insert'],
        rules: { select: { op: "owner" }, insert: { op: "owner" } },
      },
    ],
  };
  assert.deepEqual(missingAccessTests(schema, null), [
    "records:select",
    "records:insert",
    "records:select:owner",
    "records:select:other_member",
    "records:select:anonymous",
    "records:insert:owner",
    "records:insert:anonymous",
  ]);
  assert.deepEqual(
    missingAccessTests(schema, {
      id: "x",
      created_at: null,
      report: { passed: true },
      reports: 1,
      coverage: [{ table: "records", action: "select", passed: true }],
    }),
    [
      "records:insert",
      "records:select:owner",
      "records:select:other_member",
      "records:select:anonymous",
      "records:insert:owner",
      "records:insert:anonymous",
    ],
  );
  assert.equal(databaseCapabilities("transactions").topic, "transactions");
  assert.equal(
    JSON.stringify(databaseCapabilities("queries")).includes("predicates"),
    false,
  );
  assert.throws(() => databaseCapabilities("all"));
});
test("maintained generated SDK compiles as browser TypeScript and exposes query/transaction contracts", () => {
  const source = readFileSync(
    new URL("../services/app-database/client-template.ts.txt", import.meta.url),
    "utf8",
  );
  const result = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
    reportDiagnostics: true,
  });
  assert.equal(result.diagnostics?.length, 0);
  assert.match(result.outputText, /transaction:/);
  assert.match(result.outputText, /credentials: ["']omit["']/);
});
test("maintained SDK typechecks with pinned Vite erasable syntax and strict settings", async () => {
  // Also exercise the SDK in a source checkout without a licensed starter.
  const config = process.env.BUMP_TEMPLATE_REPOSITORY_DIR
    ? ts.parseConfigFileTextToJson(
        "tsconfig.app.json",
        readFileSync(resolve(await (await import("../../scripts/local-template.mjs")).templateSourceDirectory(), "tsconfig.app.json"), "utf8"),
      ).config
    : { compilerOptions: {
        target: "ES2022", module: "ESNext", moduleResolution: "bundler",
        strict: true, erasableSyntaxOnly: true, noEmit: true, skipLibCheck: true,
        noUnusedLocals: true, noUnusedParameters: true, verbatimModuleSyntax: true,
      } };
  assert.equal(config.compilerOptions.erasableSyntaxOnly, true);
  const { tsBuildInfoFile: _buildInfo, ...settings } = config.compilerOptions;
  // The SDK has no Vite imports; use the installed TypeScript DOM libraries.
  const converted = ts.convertCompilerOptionsFromJson(
    { ...settings, types: [] },
    process.cwd(),
  );
  assert.equal(converted.errors.length, 0);
  const directory = resolve(".local/sdk-template-typecheck").replace(
    /\\/g,
    "/",
  );
  const key = (file: string) => file.replace(/\\/g, "/").toLowerCase();
  const check = (source: string) => {
    const files = new Map([
      [key(directory + "/client.ts"), source],
      [
        key(directory + "/config.ts"),
        'export const databaseConfig = {projectId:"fixture",origin:"https://fixture.example.test"} as const;',
      ],
    ]);
    const host = ts.createCompilerHost(converted.options);
    const getSourceFile = host.getSourceFile.bind(host),
      fileExists = host.fileExists.bind(host),
      readFile = host.readFile.bind(host),
      directoryExists = host.directoryExists?.bind(host);
    host.getSourceFile = (file, language, ...rest) =>
      files.has(key(file))
        ? ts.createSourceFile(file, files.get(key(file))!, language, true)
        : getSourceFile(file, language, ...rest);
    host.fileExists = (file) => files.has(key(file)) || fileExists(file);
    host.readFile = (file) => files.get(key(file)) ?? readFile(file);
    host.directoryExists = (dir) =>
      key(dir) === key(directory) || Boolean(directoryExists?.(dir));
    return ts.getPreEmitDiagnostics(
      ts.createProgram(
        [directory + "/client.ts", directory + "/config.ts"],
        converted.options,
        host,
      ),
    );
  };
  const previous = readFileSync(
    new URL("./fixtures/database-client-v2.txt", import.meta.url),
    "utf8",
  );
  assert.ok(
    check(previous).some((d) => d.code === 1294),
    "Regression fixture must reproduce the real template build error",
  );
  const current = readFileSync(
    new URL("../services/app-database/client-template.ts.txt", import.meta.url),
    "utf8",
  );
  const diagnostics = check(current);
  assert.deepEqual(
    diagnostics.map((d) =>
      ts.flattenDiagnosticMessageText(d.messageText, "\n"),
    ),
    [],
  );
});
