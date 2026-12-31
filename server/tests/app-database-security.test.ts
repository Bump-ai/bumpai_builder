import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  boundedReviewFiles,
  finding,
  inspectSecurityPolicies,
  inspectSecuritySource,
  redactSecurityText,
  hashSource,
} from "../services/app-security/analysis.js";
import { parseModelSecurityReview } from "../services/app-security/reviewer.js";
import { runSecurityPipeline } from "../services/app-security/pipeline.js";
import {
  planDatabaseAccess,
  verifyAccessPlan,
} from "../services/app-database/access.js";
import { parseTableDefinitions } from "../services/app-database/schema.js";
import {
  ValidationRepairBudget,
  databaseValidationOutcome,
} from "../services/validationRepairBudget.js";
import { uiContractPreflight } from "../services/app-database/ui-contract.js";
import { scanModelSelection } from "../services/app-security/model-access.js";
import { DEFAULT_MODEL_ID } from "../config/llm_models.js";
import { securityReviewContent } from "../services/app-security/review-model.js";
import {
  SecurityReviewError,
  securityReviewFailureDetail,
} from "../services/app-security/review-errors.js";
const source = [
  {
    path: "src/App.tsx",
    content: "export default function App(){return <h1>Public community</h1>}",
  },
];
test("scan model selection is exact, provider scoped and never silently falls back", () => {
  const defaultScan = scanModelSelection(undefined, null);
  assert.equal(defaultScan.config.id, DEFAULT_MODEL_ID);
  assert.equal(defaultScan.config.requiresUserKey, false);
  assert.equal(defaultScan.credentialId, undefined);
  assert.equal(scanModelSelection("gpt-6.2-sol", null).config.provider, "openai");
  assert.equal(scanModelSelection("gemini-4-neon", null).config.provider, "gemini");
  for (const [model, provider] of [
    ["glm-5.3", "opencode"],
    ["gpt-5.6-luna", "opencode"],
    ["ollama:glm-5.2", "ollama"],
    ["deepseek:deepseek-v4-pro", "deepseek"],
    ["gemini:gemini-4-neon", "gemini"],
    ["openai:gpt-6.2-sol", "openai"],
  ])
    assert.equal(
      scanModelSelection(model, "a".repeat(24)).config.provider,
      provider,
    );
  assert.throws(
    () => scanModelSelection("unavailable-model", null),
    /not supported/,
  );
  assert.throws(
    () => scanModelSelection("gemini-3.0-pro", null),
    /not supported/,
  );
  assert.throws(() => scanModelSelection("", null), /not supported/);
  assert.throws(
    () => scanModelSelection("gemini-4-neon", "a".repeat(24)),
    /Platform/,
  );
  assert.throws(
    () => scanModelSelection("glm-5.3", "raw-secret-value"),
    /connected/,
  );
  assert.deepEqual(
    securityReviewContent([
      { type: "thinking", text: "not output" },
      { type: "text", text: '```json\n{"findings":[]}\n```' },
    ]),
    { findings: [] },
  );
  assert.throws(() =>
    securityReviewContent('{"findings":[]} trailing command'),
  );
});
const schema: any = {
  revision: 1,
  tables: [
    {
      name: "posts",
      access: "public_read",
      verified: true,
      columns: [{ name: "body", type: "text", nullable: false }],
    },
  ],
};
const input = {
  projectId: "a".repeat(24),
  files: source,
  schema,
  missing: ["posts:select:anonymous"],
  sourceIncomplete: false,
  includeUi: true,
  purpose: "Public community with author-only editing",
};
const deps = {
  phase: async () => {},
  review: async () => null,
  testAccess: async () => {
    throw Error("must not run");
  },
  ui: async () => ({
    status: "not_run" as const,
    detail: "No optional contract",
  }),
};
test("reviewer output failures are actionable and never expose provider bodies or private reasoning", () => {
  for (const [value, reason, code] of [
    ["", undefined, "empty"],
    ['{"findings":[]}', "length", "truncated"],
    ["not JSON", undefined, "format"],
    ["x".repeat(120001), undefined, "size"],
  ] as const) {
    assert.throws(
      () => securityReviewContent(value, reason),
      (error: any) =>
        error instanceof SecurityReviewError && error.code === code,
    );
  }
  for (const error of [
    Object.assign(new Error("private-provider-body"), { status: 401 }),
    Object.assign(new Error("private-provider-body"), { status: 429 }),
    Object.assign(new Error("private-provider-body"), { name: "TimeoutError" }),
    new Error("private-provider-body"),
  ]) {
    const detail = securityReviewFailureDetail(error);
    assert.ok(!detail.includes("private-provider-body"));
    assert.match(detail, /website build result is unchanged/);
  }
  assert.match(securityReviewFailureDetail({ status: 401 }), /authenticate/);
  assert.match(securityReviewFailureDetail({ status: 429 }), /rate-limited/);
});
test("an empty or truncated AI stage remains incomplete without a pass or a repair/build loop", async () => {
  for (const code of ["empty", "truncated"] as const) {
    let calls = 0;
    const result = await runSecurityPipeline(input, {
      ...deps,
      review: async () => {
        calls++;
        throw new SecurityReviewError(code);
      },
    });
    assert.equal(calls, 1);
    assert.equal(result.coverage, "partial");
    assert.equal(result.stages.find((s) => s.id === "logic")?.status, "failed");
    assert.match(
      result.stages.find((s) => s.id === "logic")!.detail,
      code === "empty" ? /no final report text/ : /output limit/,
    );
  }
});
test("extended UI diagnostics collect independent row-count mistakes with paths in one pass", () => {
  const issues = uiContractPreflight({
    flows: [
      {
        requests: [
          { query: { action: "delete", expectedAffectedRows: 1 }, rows: [] },
          { query: { action: "update", expectedAffectedRows: 1 }, rows: [] },
          { status: 403, rows: [] },
        ],
      },
    ],
  });
  assert.equal(issues.length, 3);
  assert.match(issues[0], /flows\[0\].requests\[0\].rows/);
  assert.match(issues[1], /requests\[1\]/);
  assert.deepEqual(
    uiContractPreflight({
      flows: [
        {
          requests: [
            {
              query: { action: "delete", expectedAffectedRows: 1 },
              rows: ["note"],
            },
          ],
        },
      ],
    }),
    [],
  );
});
test("source review distinguishes deliberate public reads from risky writes and avoids secret values", () => {
  assert.deepEqual(inspectSecurityPolicies(schema, []), []);
  const publicWrite = structuredClone(schema);
  publicWrite.tables[0].rules = { insert: { op: "public" } };
  assert.equal(inspectSecurityPolicies(publicWrite, [])[0].severity, "warning");
  const broken = structuredClone(schema);
  broken.tables[0].verified = false;
  assert.equal(inspectSecurityPolicies(broken, [])[0].confidence, "confirmed");
  const secret = "sk-" + "a".repeat(30);
  const files = [
    {
      path: "src/App.tsx",
      content: `const key='${secret}';\nel.innerHTML = untrusted;`,
    },
  ];
  const risks = inspectSecuritySource(files);
  assert.equal(risks.length, 2);
  assert.ok(!JSON.stringify(risks).includes(secret));
  assert.equal(risks[1].confidence, "review");
  assert.equal(risks[1].line, 2);
});
test("redaction covers structured and source credentials while preserving valid review JSON", () => {
  for (const raw of [
    'password: "private-password"',
    '"api_key":"private-apikey"',
    "clientSecret = 'private-secret'",
    "postgresql://person:private@host/db",
    "-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----",
  ]) {
    assert.ok(!redactSecurityText(raw).includes("private-password"));
    assert.ok(!redactSecurityText(raw).includes("private-apikey"));
    assert.ok(!redactSecurityText(raw).includes("private-secret"));
    assert.ok(!redactSecurityText(raw).includes("person:private"));
  }
  assert.deepEqual(JSON.parse(redactSecurityText('{"api_key":"abcdefghij"}')), {
    api_key: "[redacted]",
  });
  const f = finding({
    severity: "warning",
    category: "secrets",
    title: "Review",
    impact: "test",
    evidence: 'apiKey="private-apikey"',
    recommendation: "rotate",
    confidence: "review",
  });
  assert.ok(!JSON.stringify(f).includes("private-apikey"));
});
test("source limits are stable and exclude env files, dependencies and path traversal", () => {
  const result = boundedReviewFiles([
    ...source,
    { path: ".env", content: "secret" },
    { path: "src/../secret.ts", content: "secret" },
    { path: "src/.env.local", content: "secret" },
    { path: "src/node_modules/a.js", content: "secret" },
    { path: "src/large.ts", content: "x".repeat(600000) },
  ]);
  assert.deepEqual(result.files, source);
  assert.deepEqual(result.omitted, ["src/large.ts"]);
  assert.equal(hashSource(source), hashSource([...source].reverse()));
});
test("AI review cannot cite unreviewed files, another table or forged source positions", () => {
  const base = {
    severity: "warning",
    category: "authorization",
    title: "Review ownership",
    impact: "Potential exposure",
    evidence: "A request accepts caller input",
    recommendation: "Verify identity at the boundary",
    path: "src/App.tsx",
    line: 1,
  };
  for (const changed of [
    { path: "../../secret" },
    { line: 20 },
    { table: "other_project" },
    { severity: "passed" },
  ])
    assert.throws(() =>
      parseModelSecurityReview(
        { findings: [{ ...base, ...changed }] },
        source,
        schema,
      ),
    );
  const parsed = parseModelSecurityReview(
    { findings: [{ ...base, confidence: "confirmed" }] },
    source,
    schema,
  );
  assert.equal(parsed.findings[0].confidence, "review");
  assert.throws(() =>
    parseModelSecurityReview(
      { findings: [], tests: { expectedRevision: 2 } },
      source,
      schema,
    ),
  );
});
test("missing reviewer and missing journeys remain partial coverage without a false permission pass", async () => {
  const result = await runSecurityPipeline(input, deps);
  assert.equal(result.coverage, "partial");
  assert.equal(result.stages.find((s) => s.id === "logic")?.status, "not_run");
  assert.equal(
    result.stages.find((s) => s.id === "permissions")?.status,
    "not_run",
  );
  assert.equal(result.stages.find((s) => s.id === "ui")?.status, "not_run");
  assert.equal(schema.tables[0].verified, true);
});
test("a clean app-specific review and actual fixture pass report their exact scope", async () => {
  let calls = 0;
  const result = await runSecurityPipeline(
    { ...input, missing: [] },
    {
      ...deps,
      review: async () => ({
        findings: [],
        tests: { expectedRevision: 1 },
        model: "fixture-reviewer",
      }),
      testAccess: async () => {
        calls++;
        return {
          passed: true,
          complete: true,
          fixturesRolledBack: true,
          missing: [],
        };
      },
      ui: async () => ({
        status: "passed",
        detail: "Two isolated synthetic journeys",
      }),
    },
  );
  assert.equal(calls, 1);
  assert.equal(result.coverage, "complete");
  assert.equal(result.model, "fixture-reviewer");
  assert.equal(
    result.stages.find((s) => s.id === "permissions")?.status,
    "passed",
  );
  assert.match(result.limitations.at(-1)!, /No real customer accounts/);
});
test("a SQL mismatch is a scan finding and invalid fixtures do not manufacture a pass", async () => {
  const review = async () => ({
    findings: [],
    tests: { expectedRevision: 1 },
    model: "fixture",
  });
  const result = await runSecurityPipeline(input, {
    ...deps,
    review,
    testAccess: async () => ({
      passed: false,
      complete: false,
      missing: ["posts:select"],
      cases: [
        { passed: false, table: "posts", action: "select", name: "outsider" },
      ],
    }),
  });
  assert.ok(result.findings.some((f) => f.category === "authorization"));
  assert.equal(result.coverage, "partial");
  const failed = await runSecurityPipeline(input, {
    ...deps,
    review,
    testAccess: async () => {
      throw Error('api_key="private-apikey"');
    },
  });
  assert.equal(
    failed.stages.find((s) => s.id === "permissions")?.status,
    "failed",
  );
  assert.ok(!JSON.stringify(failed).includes("private-apikey"));
});
test("static apps, unavailable native backends and truncated source do not get the same assurance", async () => {
  const staticResult = await runSecurityPipeline(
    { ...input, schema: undefined, missing: [], includeUi: false },
    deps,
  );
  assert.equal(
    staticResult.stages.find((s) => s.id === "catalog")?.status,
    "not_applicable",
  );
  const unavailable = await runSecurityPipeline(
    {
      ...input,
      schema: undefined,
      backendUnavailable: true,
      sourceIncomplete: true,
    },
    deps,
  );
  assert.equal(
    unavailable.stages.find((s) => s.id === "catalog")?.status,
    "not_run",
  );
  assert.equal(unavailable.coverage, "partial");
});
test("basic catalog readiness cannot reset optional test failures or consume build attempts", () => {
  const budget = new ValidationRepairBudget();
  budget.fail("database", 1, "a");
  assert.equal(
    databaseValidationOutcome("verify_app_backend", {
      verification: {
        scope: "basic",
        readyForBuild: true,
        policyFixtures: { missingCommands: [] },
      },
    })?.complete,
    false,
  );
  budget.fail("database", 1, "same round");
  assert.match(budget.message("database"), /1\/3/);
  budget.fail("database", 2, "b");
  budget.fail("database", 3, "c");
  assert.ok(budget.exhausted("database"));
  assert.match(budget.message("build"), /0\/10/);
  for (let n = 0; n < 10; n++) budget.beginBuild();
  assert.throws(() => budget.beginBuild(), /10 build_project/);
});
test("concise private, member, public and conditional plans retain signing and typed RLS protection", () => {
  const keys = [
      "BUMP_LOCAL_MODE",
      "BUMP_DATABASE_ADMIN_URL",
      "BUMP_DATABASE_ROLE_SECRET",
      "BUMP_DATABASE_NAMESPACE",
    ],
    saved = keys.map((k) => process.env[k]);
  Object.assign(process.env, {
    BUMP_LOCAL_MODE: "true",
    BUMP_DATABASE_ADMIN_URL: "postgresql://fixture:fixture@127.0.0.1/postgres",
    BUMP_DATABASE_ROLE_SECRET: "fixture".repeat(8),
    BUMP_DATABASE_NAMESPACE: "bump_test",
  });
  try {
    for (const [access, audience] of [
      ["private", "owner"],
      ["member_read", "members"],
      ["public_read", "public"],
    ]) {
      const tables = parseTableDefinitions([
        {
          name: "records",
          access,
          columns: [{ name: "body", type: "text", nullable: false }],
        },
      ]);
      const plan = planDatabaseAccess(
        "a".repeat(24),
        "owner",
        tables,
        { revision: 0, tables: [] },
        {
          expectedRevision: 0,
          purpose: "Records with the product's intended access",
          context: {
            audiences: [
              {
                table: "records",
                audience,
                reason: "Readers follow the requested product access",
              },
            ],
          },
        },
      );
      const verified = verifyAccessPlan(
        plan.planId,
        "a".repeat(24),
        "owner",
        tables,
        0,
      );
      assert.equal(verified.mode, "basic");
      assert.equal(verified.expectations.length, 4);
      assert.equal(
        verified.expectations.find((e) => e.actor === "anonymous")?.allowed,
        access === "public_read",
      );
      assert.throws(() =>
        verifyAccessPlan(plan.planId, "b".repeat(24), "owner", tables, 0),
      );
    }
    const privateTables = parseTableDefinitions([
      {
        name: "records",
        access: "private",
        columns: [{ name: "body", type: "text", nullable: false }],
      },
    ]);
    assert.throws(
      () =>
        planDatabaseAccess(
          "a".repeat(24),
          "owner",
          privateTables,
          { revision: 0, tables: [] },
          {
            expectedRevision: 0,
            purpose: "Public community discussion",
            context: {
              audiences: [
                {
                  table: "records",
                  audience: "public",
                  reason: "Anyone can read all public posts",
                },
              ],
            },
          },
        ),
      /conflicts/,
    );
  } finally {
    keys.forEach((k, i) => {
      if (saved[i] === undefined) delete process.env[k];
      else process.env[k] = saved[i];
    });
  }
});
test("normal build has no extended UI contract gate, while core catalog checks remain mandatory", () => {
  const build = readFileSync(
    new URL("../tools/BuildTool.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(build, /prepareDatabaseUiBuild\(/);
  assert.match(build, /prepareAppBackendBuild\(/);
  assert.match(build, /diagnoseBuild\(this\.projectId,\s*undefined,\s*options\?\.abortSignal\)/);
  const backend = readFileSync(
    new URL("../services/app-database/source.ts", import.meta.url),
    "utf8",
  );
  assert.match(backend, /assertDatabaseVerified\(manifest.projectId\)/);
  assert.match(backend, /options.verificationScope === "deep"/);
});
