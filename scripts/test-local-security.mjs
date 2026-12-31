// Isolated local Mongo/storage + actual scan worker/router and Security UI.
// No human browser session, real credential or existing project is used.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import express from "express";
import mongoose from "mongoose";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { chromium } from "playwright";
import { create as createTar } from "tar";
import { GEMINI_PLATFORM_MODELS } from "../src/lib/builder/platform-models.ts";
import { localEnvironment } from "./local-env.mjs";
Object.assign(process.env, localEnvironment(), {
  BUMP_LOCAL_LLM_MODE: "fixture",
  REDIS_URI: "",
  REDIS_URL: "",
  GEMINI_API_KEY: "",
});
process.env.BUMP_DATABASE_NAMESPACE = `bump_sec_${randomBytes(3).toString("hex")}`;
for (const key of ["MONGODB_URI", "BUMP_DATABASE_ADMIN_URL"])
  assert.ok(
    ["127.0.0.1", "localhost"].includes(new URL(process.env[key]).hostname),
  );
const dbName = `bump_security_fixture_${randomBytes(6).toString("hex")}`,
  directory = path.resolve(".local/security-ui-artifacts");
let server, browser, bucket, paths, cleanupProjectId;
const originalFetch = globalThis.fetch;
const checks = [];
const pass = (name) => {
  checks.push(name);
  console.log("PASS " + name);
};
try {
  await mkdir(directory, { recursive: true });
  await mongoose.connect(process.env.MONGODB_URI, { dbName });
  const { default: Project } = await import(
      "../server/models/ProjectMetadata.mongoose.ts"
    ),
    { AppSecurityScanModel: Scan } = await import(
      "../server/models/AppSecurityScan.mongoose.ts"
    );
  const service = await import("../server/services/app-security/service.ts");
  const { createStorage } = await import("../server/local/storage.ts"),
    { sourceObjectPaths, cacheSourceBundle } = await import(
      "../server/services/sourceBundle.ts"
    );
  const project = await Project.create({
    workspaceId: new mongoose.Types.ObjectId(),
    userId: "local|security-fixture",
    creatorId: "local|security-fixture",
    name: "Security fixture",
    aiProjectId: new mongoose.Types.ObjectId(),
    projectPath: "test/security",
    hasSuccessfulBuild: true,
    checkpointGeneration: "1",
  });
  const projectId = String(project._id),
    actor = "local|security-fixture";
  cleanupProjectId = projectId;
  const { Session } = await import("../server/models.ts");
  const session = await Session.create({
    project: project.aiProjectId,
    projectMetadataId: project._id,
  });
  const { ChatHistoryManager } = await import("../server/chat-history.ts");
  const earlierHistory = new ChatHistoryManager(String(session._id));
  await earlierHistory.loadFromDatabase();
  const files = [
    {
      path: "src/App.tsx",
      name: "App.tsx",
      content:
        '// Deliberately synthetic test credential, never valid\nconst key="sk-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";\nexport default function App(){return <h1>Fixture</h1>}',
      sizeBytes: 180,
    },
  ];
  paths = sourceObjectPaths(actor, String(project.aiProjectId), null);
  bucket = createStorage().bucket(process.env.GCP_BUCKET_NAME);
  await cacheSourceBundle(paths.bundle, {
    schemaVersion: 1,
    projectId: String(project.aiProjectId),
    checkpointId: null,
    generation: "1",
    files,
    omittedFileCount: 0,
    omitted: [],
    truncated: false,
  });
  const { ensureProjectBackend, requireProjectBackend } = await import(
      "../server/services/app-database/service.ts"
    ),
    { applyDatabaseMigration } = await import(
      "../server/services/app-database/schema.ts"
    ),
    { planDatabaseAccess } = await import(
      "../server/services/app-database/access.ts"
    ),
    { verifyBackendManifest } = await import(
      "../server/services/app-database/source.ts"
    ),
    { platformOrigin } = await import("../server/services/app-auth/policy.ts");
  await ensureProjectBackend(projectId);
  const binding = await requireProjectBackend(projectId),
    tables = [
      {
        name: "notes",
        access: "private",
        columns: [{ name: "body", type: "text", nullable: false }],
      },
    ];
  const plan = planDatabaseAccess(
    projectId,
    actor,
    tables,
    { revision: 0, tables: [] },
    {
      expectedRevision: 0,
      purpose: "Private notes with per-author editing and deletion",
      context: {
        audiences: [
          {
            table: "notes",
            audience: "owner",
            reason: "Each member keeps their personal notes private",
          },
        ],
      },
    },
    binding.authEpoch,
  );
  const dbSchema = await applyDatabaseMigration(projectId, tables, 0, {
    planId: plan.planId,
    actor,
    backendEpoch: binding.authEpoch,
  });
  const manifest = {
    version: 1,
    projectId,
    origin: platformOrigin(),
    schema: dbSchema,
    policyWarning: {
      kind: "rls",
      issues: ["Untrusted fabricated source warning"],
    },
  };
  assert.equal(
    (await verifyBackendManifest(manifest, projectId)).policyWarning,
    undefined,
  );
  await assert.rejects(
    () =>
      verifyBackendManifest(manifest, projectId, { verificationScope: "deep" }),
    /missing access/,
  );
  const { runSecurityPipeline } = await import(
      "../server/services/app-security/pipeline.ts"
    ),
    { testDatabaseAccess, accessTestEvidence, missingAccessTests } =
      await import("../server/services/app-database/access-tests.ts"),
    { withProjectTransaction } = await import(
      "../server/services/app-database/postgres.ts"
    );
  const tests = {
    expectedRevision: 1,
    actors: ["alice", "bob"],
    fixtures: [
      {
        name: "note",
        table: "notes",
        actor: "alice",
        values: { body: "Rollback only" },
      },
    ],
    cases: [
      {
        name: "Owner reads",
        actor: "alice",
        query: { table: "notes", action: "select" },
        expected: { fixtures: ["note"] },
      },
      {
        name: "Other member cannot read",
        actor: "bob",
        query: { table: "notes", action: "select" },
        expected: { denied: true },
      },
      {
        name: "Anonymous cannot read",
        actor: null,
        query: { table: "notes", action: "select" },
        expected: { denied: true },
      },
    ],
  };
  for (const entry of tests.cases)
    entry.query.filters = { id: { fixture: "note" } };
  const probe = await runSecurityPipeline(
    {
      projectId,
      files,
      schema: dbSchema,
      missing: missingAccessTests(dbSchema, null),
      sourceIncomplete: false,
      includeUi: false,
      purpose: plan.purpose,
    },
    {
      phase: async () => {},
      review: async () => ({
        findings: [],
        tests,
        model: "explicit local fixture",
      }),
      testAccess: (input) => testDatabaseAccess(projectId, input),
      ui: async () => ({ status: "not_run", detail: "Not requested" }),
    },
  );
  assert.equal(
    probe.stages.find((s) => s.id === "permissions").status,
    "findings",
  );
  assert.equal(
    (await accessTestEvidence(projectId, dbSchema)).report.passed,
    true,
  );
  assert.equal(
    await withProjectTransaction(
      projectId,
      "manager",
      async (client) =>
        (await client.query("SELECT count(*)::int AS count FROM app.notes"))
          .rows[0].count,
    ),
    0,
  );
  pass(
    "Real PostgreSQL basic build readiness needs no fixtures; deep coverage stays separate and scan probes roll back all records",
  );
  const { Credential } = await import(
      "../server/models/Credential.mongoose.ts"
    ),
    { authorizeScanModel } = await import(
      "../server/services/app-security/model-access.ts"
    );
  const keyId = new mongoose.Types.ObjectId();
  await Credential.collection.insertOne({
    _id: keyId,
    userId: actor,
    provider: "opencode",
    label: "Fixture reference",
    maskedKey: "fixture",
  });
  await assert.rejects(
    () => authorizeScanModel(projectId, actor, "ollama:glm-5.2", String(keyId)),
    /own connected key/,
  );
  await assert.rejects(
    () => authorizeScanModel(projectId, "other-user", "glm-5.3", String(keyId)),
    /Only project/,
  );
  const { default: Subscription } = await import(
    "../server/models/WorkspaceSubscription.mongoose.ts"
  );
  await Subscription.collection.insertOne({
    workspaceId: project.workspaceId,
    planId: "solo",
    status: "active",
  });
  assert.equal(
    (await authorizeScanModel(projectId, actor, "glm-5.3", String(keyId)))
      .config.id,
    "glm-5.3",
  );
  await Credential.deleteOne({ _id: keyId });
  await assert.rejects(
    () => authorizeScanModel(projectId, actor, "glm-5.3", String(keyId)),
    /own connected key/,
  );
  pass(
    "Provider mismatch, cross-owner access and revoked connected keys fail before any reviewer invocation",
  );
  await Scan.init();
  const id = randomUUID(),
    one = await service.queueSecurityScan(projectId, actor, {
      id,
      includeUi: false,
    });
  assert.equal(
    one.id,
    (
      await service.queueSecurityScan(projectId, actor, {
        id,
        includeUi: false,
      })
    ).id,
  );
  await assert.rejects(
    () =>
      service.queueSecurityScan(projectId, "another-owner", {
        id,
        includeUi: false,
      }),
    /another request/,
  );
  await assert.rejects(
    () => service.queueSecurityScan(projectId, actor, { id, includeUi: true }),
    /another request/,
  );
  await assert.rejects(
    () => service.queueSecurityScan(projectId, actor, { id: randomUUID() }),
    /active scan/,
  );
  await assert.rejects(
    () =>
      service.queueSecurityScan(projectId, actor, {
        id: randomUUID(),
        projectId: "another",
      }),
    /UUID/,
  );
  pass(
    "Durable scan identity, idempotency, conflict and one active scan per project",
  );
  assert.equal(await service.executeOneSecurityScan(), true);
  let state = await service.appSecurityState(projectId, true);
  assert.equal(state.scans[0].status, "completed");
  const history = (await Session.findById(session._id)).chatHistory;
  assert.equal(
    history.filter((m) => m.stepId === `security-${id}-accepted`).length,
    0,
  );
  assert.equal(
    history.filter((m) => m.stepId === `security-${id}-completed`).length,
    0,
  );
  assert.equal(history.length, 0);
  earlierHistory.addMessage("assistant", "Generation finished separately");
  await earlierHistory.saveToDatabase();
  assert.equal(
    (await Session.findById(session._id)).chatHistory.filter((m) =>
      m.stepId?.startsWith(`security-${id}-`),
    ).length,
    0,
  );
  assert.equal(state.scans[0].result.coverage, "partial");
  assert.equal(state.build.succeeded, true);
  assert.ok(
    state.scans[0].result.findings.some((f) => f.category === "secrets"),
  );
  assert.ok(!JSON.stringify(state).includes("sk-aaaa"));
  assert.ok(!JSON.stringify(state).includes("requestHash"));
  assert.ok(!JSON.stringify(state).includes("leaseOwner"));
  pass(
    "Real worker scans saved local source, redacts findings and preserves website build success",
  );
  const findingId = state.scans[0].result.findings[0].id;
  await assert.rejects(
    () => service.securityFixContext(projectId, id, ["b".repeat(24)]),
    /does not belong/,
  );
  assert.match(
    (await service.securityFixContext(projectId, id, [findingId])).prompt,
    /Review and fix only/,
  );
  const stale = await service.queueSecurityScan(projectId, actor, {
    id: randomUUID(),
  });
  await Scan.updateOne(
    { id: stale.id },
    {
      $set: {
        status: "running",
        leaseOwner: "expired-owner",
        leaseUntil: new Date(Date.now() - 60000),
        workerSlot: 0,
      },
    },
  );
  assert.equal(await service.executeOneSecurityScan(), false);
  assert.equal((await Scan.findOne({ id: stale.id })).status, "interrupted");
  assert.equal(
    (
      await Scan.updateOne(
        { id: stale.id, status: "running", leaseOwner: "expired-owner" },
        { $set: { phase: "must not publish" } },
      )
    ).matchedCount,
    0,
  );
  pass(
    "Expired workers interrupt safely and stale lease owners cannot publish results",
  );
  const p2 = new mongoose.Types.ObjectId(),
    p3 = new mongoose.Types.ObjectId();
  const rows = await Scan.create(
    [p2, p3].map((projectId) => ({
      id: randomUUID(),
      projectId,
      actor,
      requestHash: "fixture",
      environment: "local",
      status: "queued",
      active: true,
      phase: "fixture",
      version: one.version,
      expiresAt: new Date(Date.now() + 60000),
    })),
  );
  const claims = await Promise.allSettled(
    rows.map((row) =>
      Scan.updateOne(
        { _id: row._id },
        {
          $set: {
            status: "running",
            workerSlot: 0,
            leaseOwner: "fixture",
            leaseUntil: new Date(Date.now() + 60000),
          },
        },
      ),
    ),
  );
  assert.equal(claims.filter((r) => r.status === "fulfilled").length, 1);
  await Scan.deleteMany({ _id: { $in: rows.map((r) => r._id) } });
  pass(
    "Actual Mongo unique lease index enforces one reviewer across concurrent claimants",
  );
  const dependencyService = await import(
      "../server/services/app-security/dependencies.ts"
    ),
    { AppDependencyAuditModel: Audit } = await import(
      "../server/models/AppDependencyAudit.mongoose.ts"
    );
  const dependencyManifest = {
      dependencies: { "fixture-public-package": "^1.0.0" },
    },
    lock = {
      lockfileVersion: 3,
      packages: {
        "": dependencyManifest,
        "node_modules/fixture-public-package": {
          version: "1.0.0",
          resolved:
            "https://registry.npmjs.org/fixture-public-package/-/fixture-public-package-1.0.0.tgz",
          integrity: "sha512-synthetic",
        },
      },
    };
  const dependencyFiles = {
      "package.json": JSON.stringify(dependencyManifest),
      "package-lock.json": JSON.stringify(lock),
    },
    advisories = {
      "fixture-public-package": [
        {
          id: 101,
          severity: "high",
          title: "Synthetic dependency advisory",
          vulnerable_versions: "<1.0.1",
          url: "https://github.com/advisories/GHSA-fixture",
        },
      ],
    };
  const auditId = randomUUID(),
    audit = await dependencyService.scanProjectDependencies(
      projectId,
      actor,
      { id: auditId },
      { read: async () => dependencyFiles, query: async () => advisories },
    );
  assert.equal(audit.status, "completed");
  assert.equal(audit.report.packages[0].issues.length, 1);
  assert.equal(audit.stale, false);
  assert.equal(
    (
      await dependencyService.scanProjectDependencies(
        projectId,
        actor,
        { id: auditId },
        {
          read: async () => {
            throw Error("must not rerun");
          },
          query: async () => {
            throw Error("must not rerun");
          },
        },
      )
    ).id,
    auditId,
  );
  await assert.rejects(
    () =>
      dependencyService.scanProjectDependencies(projectId, "another-actor", {
        id: auditId,
      }),
    /another request/,
  );
  assert.match(
    (await dependencyService.dependencyFixContext(projectId, auditId)).prompt,
    /Do not blindly force/,
  );
  const newerAudit = await dependencyService.scanProjectDependencies(
    projectId,
    actor,
    { id: randomUUID() },
    { read: async () => dependencyFiles, query: async () => advisories },
  );
  assert.notEqual(newerAudit.id, auditId);
  assert.match(
    (await dependencyService.dependencyFixContext(projectId, auditId)).prompt,
    /fixture-public-package/,
  );
  await assert.rejects(
    () => dependencyService.dependencyFixContext(String(p2), auditId),
    /Project not found/,
  );
  await Audit.updateOne(
    { id: auditId },
    { $set: { updatedAt: new Date(Date.now() - 86400001) } },
    { timestamps: false },
  );
  await assert.rejects(
    () => dependencyService.dependencyFixContext(projectId, auditId),
    /outdated/,
  );
  await Audit.updateOne(
    { id: auditId },
    { $set: { updatedAt: new Date() } },
    { timestamps: false },
  );
  await Audit.create({
    id: randomUUID(),
    projectId: p2,
    actor,
    environment: "local",
    version: "fixture",
    status: "running",
    active: true,
    slot: 0,
    createdAt: new Date(Date.now() - 120000),
    expiresAt: new Date(Date.now() + 60000),
  });
  await dependencyService.dependencyAuditState(projectId, true);
  assert.equal(await Audit.countDocuments({ projectId: p2, active: true }), 0);
  const active = await Audit.create({
    id: randomUUID(),
    projectId,
    actor,
    environment: "local",
    version: "fixture",
    status: "running",
    active: true,
    slot: 0,
    expiresAt: new Date(Date.now() + 60000),
  });
  await assert.rejects(
    () =>
      dependencyService.scanProjectDependencies(projectId, actor, {
        id: randomUUID(),
      }),
    /already running/,
  );
  await Audit.deleteOne({ _id: active._id });
  const occupied = await Audit.create(
    [p2, p3].map((projectId, slot) => ({
      id: randomUUID(),
      projectId,
      actor,
      environment: "local",
      version: "fixture",
      status: "running",
      active: true,
      slot,
      expiresAt: new Date(Date.now() + 60000),
    })),
  );
  await assert.rejects(
    () =>
      dependencyService.scanProjectDependencies(projectId, actor, {
        id: randomUUID(),
      }),
    /capacity is busy/,
  );
  await Audit.deleteMany({ _id: { $in: occupied.map((row) => row._id) } });
  pass(
    "Real dependency reports are idempotent, version-bound, private, concurrency-limited and recover interrupted scans",
  );
  const dependencyDirectory = path.join(directory, "dependency-source");
  await mkdir(dependencyDirectory, { recursive: true });
  const uiLock = JSON.parse(dependencyFiles["package-lock.json"]);
  for (let i = 0; i < 12; i++)
    uiLock.packages[`node_modules/fixture-transitive-${i}`] = {
      version: "1.0.0",
      resolved: `https://registry.npmjs.org/fixture-transitive-${i}/-/fixture-transitive-${i}-1.0.0.tgz`,
      integrity: "sha512-synthetic",
    };
  dependencyFiles["package-lock.json"] = JSON.stringify(uiLock);
  for (const [name, content] of Object.entries(dependencyFiles))
    await writeFile(path.join(dependencyDirectory, name), content);
  const chunks = [];
  for await (const chunk of createTar(
    { gzip: true, cwd: dependencyDirectory },
    ["package.json", "package-lock.json"],
  ))
    chunks.push(chunk);
  await bucket.file(paths.archive).save(Buffer.concat(chunks));
  const [archiveMetadata] = await bucket.file(paths.archive).getMetadata();
  await Project.updateOne(
    { _id: projectId },
    { $set: { checkpointGeneration: String(archiveMetadata.generation) } },
  );
  await bucket.file(paths.bundle).delete({ ignoreNotFound: true });
  await cacheSourceBundle(paths.bundle, {
    schemaVersion: 1,
    projectId: String(project.aiProjectId),
    checkpointId: null,
    generation: String(archiveMetadata.generation),
    files,
    omittedFileCount: 0,
    omitted: [],
    truncated: false,
  });
  globalThis.fetch = async (input, options) => {
    if (
      String(input) ===
      "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk"
    ) {
      assert.deepEqual(JSON.parse(options.body), {
        "fixture-public-package": ["1.0.0"],
        ...Object.fromEntries(
          Array.from({ length: 12 }, (_, i) => [
            `fixture-transitive-${i}`,
            ["1.0.0"],
          ]),
        ),
      });
      return new Response(JSON.stringify(advisories), {
        headers: { "content-type": "application/json" },
      });
    }
    return originalFetch(input, options);
  };
  await build({
    entryPoints: ["dev/fixtures/security-workspace.tsx"],
    outfile: path.join(directory, "fixture.js"),
    bundle: true,
    format: "esm",
    platform: "browser",
    jsx: "automatic",
    alias: { "@": path.resolve("src") },
    define: {
      "process.env": JSON.stringify({
        NODE_ENV: "development",
        NEXT_PUBLIC_API_ENABLED: "true",
        NEXT_PUBLIC_API_BASE_URL: "",
      }),
    },
    logLevel: "silent",
  });
  const css = await postcss([tailwind({ base: process.cwd() })]).process(
    await readFile("src/app/globals.css", "utf8"),
    { from: path.resolve("src/app/globals.css") },
  );
  await writeFile(path.join(directory, "fixture.css"), css.css);
  const app = express(),
    token = randomUUID();
  let role = "owner";
  app.use(express.json());
  app.get("/api/auth/token", (_req, res) => res.json({ token }));
  app.get("/api/api-key/keys", (_req, res) =>
    res.json({
      keys: [
        {
          id: String(keyId),
          provider: "opencode",
          label: "UI fixture reference",
          maskedKey: "fixture",
          isDefault: true,
        },
      ],
    }),
  );
  app.use(
    "/api/projects/:id/security",
    (req, res, next) => {
      if (req.headers.authorization !== `Bearer ${token}`)
        return res.status(401).json({ error: "Fixture auth required" });
      if (req.params.id !== projectId)
        return res.status(404).json({ error: "Fixture project only" });
      req.project = project;
      req.userId = actor;
      req.userProjectRole = role;
      next();
    },
    (await import("../server/routes/projectSecurityRoutes.ts")).default,
  );
  app.use("/assets", express.static(directory));
  app.get("/", (_req, res) =>
    res
      .type("html")
      .send(
        '<!doctype html><html class="dark"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/fixture.css"></head><body><div id="root"></div><script type="module" src="/assets/fixture.js"></script></body></html>',
      ),
  );
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`,
    base = `${origin}/api/projects/${projectId}/security`,
    headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };
  assert.equal((await fetch(base)).status, 401);
  assert.equal(
    (await fetch(`${origin}/api/projects/${p2}/security`, { headers })).status,
    404,
  );
  role = "viewer";
  assert.equal((await fetch(base, { headers })).status, 200);
  assert.equal(
    (
      await fetch(base + "/repairs", {
        method: "POST",
        headers,
        body: JSON.stringify({
          id: randomUUID(),
          kind: "verification",
          scanId: id,
        }),
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(base + "/dependencies/scans", {
        method: "POST",
        headers,
        body: JSON.stringify({ id: randomUUID() }),
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(base + `/dependencies/${auditId}/fix-context`, {
        method: "POST",
        headers,
        body: "{}",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(base + "/scans", {
        method: "POST",
        headers,
        body: JSON.stringify({ id: randomUUID() }),
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(base + `/scans/${id}/fix-context`, {
        method: "POST",
        headers,
        body: JSON.stringify({ findings: [findingId] }),
      })
    ).status,
    403,
  );
  role = "owner";
  pass(
    "Actual routes reject anonymous/cross-project starts and viewer mutation privileges",
  );
  browser = await chromium.launch({
    headless: true,
    ...(process.env.BUMP_TEST_BROWSER_CHANNEL
      ? { channel: process.env.BUMP_TEST_BROWSER_CHANNEL }
      : process.platform === "win32"
        ? { channel: "chrome" }
        : {}),
  });
  const page = await browser.newPage({
      viewport: { width: 1280, height: 1000 },
    }),
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/?project=${projectId}`);
  await page.getByText("Website built successfully", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Run Deep Scan" }).click();
  await page
    .getByRole("dialog", { name: "Choose your security reviewer" })
    .waitFor();
  await page.getByRole("button", { name: /Select AI model:/ }).click();
  await page.getByRole("menuitem", { name: /OpenCode Go/ }).hover();
  await page.getByRole("menuitem", { name: "GLM-5.3", exact: true }).click();
  await page.getByRole("button", { name: /UI fixture reference/ }).waitFor();
  await page.getByRole("button", { name: /Select AI model:/ }).click();
  await page.getByRole("menuitem", { name: "Bump AI", exact: true }).hover();
  const [platformReviewer] = GEMINI_PLATFORM_MODELS;
  await page
    .getByRole("menuitem", { name: platformReviewer.label, exact: true })
    .click();
  await page.getByRole("button", { name: /Platform Key/ }).waitFor();
  await page.getByRole("button", { name: "Start Deep Scan" }).click();
  await page.getByRole("button", { name: "Scan in progress" }).waitFor();
  assert.equal(
    (await service.appSecurityState(projectId, true)).scans[0].reviewer.modelId,
    platformReviewer.id,
  );
  await page.reload();
  await page.getByRole("button", { name: "Scan in progress" }).waitFor();
  assert.equal(await Scan.countDocuments({ projectId, active: true }), 1);
  await service.executeOneSecurityScan();
  const currentUiScan = await Scan.findOne({ projectId, status: "completed" })
    .sort({ createdAt: -1 })
    .lean();
  const extraUiFindings = Array.from({ length: 12 }, (_, i) => ({
    id: new mongoose.Types.ObjectId().toString(),
    title: `Synthetic compact finding ${i}`,
    severity: "info",
    category: "secrets",
    impact: "Synthetic layout fixture only.",
    evidence: "Synthetic evidence.",
    recommendation: "Inspect the fixture.",
    confidence: "review",
  }));
  await Scan.updateOne(
    { _id: currentUiScan._id },
    { $push: { "result.findings": { $each: extraUiFindings } } },
  );
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.getByText("Coverage: partial.", { exact: false }).waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: /^Secrets & credentials/ })
      .getAttribute("aria-expanded"),
    "false",
  );
  await page.getByRole("button", { name: /^Secrets & credentials/ }).click();
  const findingViewport = await page
    .getByRole("region", { name: "Scrollable security findings", exact: true })
    .evaluate((el) => ({ height: el.clientHeight, total: el.scrollHeight }));
  assert.ok(
    findingViewport.height <= 288 &&
      findingViewport.total > findingViewport.height,
  );
  assert.equal(
    await page
      .getByRole("region", { name: "Security findings", exact: true })
      .locator("article details[open]")
      .count(),
    0,
  );
  await page
    .getByRole("checkbox", { name: /Select Credential material/ })
    .check();
  await page.getByRole("button", { name: "Try to fix selected (1)" }).click();
  await page.getByRole("dialog").waitFor();
  assert.equal(await page.getByTestId("sent-fix").count(), 0);
  assert.equal(
    await page.getByRole("textbox", { name: "Security fix request" }).count(),
    0,
  );
  await page
    .getByRole("dialog", { name: "Choose a model for this fix" })
    .getByText(/Platform Key.*Bump AI/)
    .waitFor();
  await page.getByRole("button", { name: "Start fix", exact: true }).click();
  await page.getByTestId("sent-fix").waitFor();
  const explicitFix = await page.getByTestId("sent-fix").innerText();
  assert.equal(explicitFix, "Explicitly sent: Fix 1 selected security issue.");
  const repairMetadata = JSON.parse(
    await page.getByTestId("fix-metadata").innerText(),
  );
  assert.equal(repairMetadata.model, platformReviewer.id);
  assert.equal(repairMetadata.selectedKeyId, null);
  assert.match(repairMetadata.securityRepairId, /^[a-f0-9-]{36}$/);
  const repairs = await import("../server/services/app-security/repairs.ts");
  const { AppSecurityRepairModel: Repair } = await import(
    "../server/models/AppSecurityRepair.mongoose.ts"
  );
  await Repair.init();
  const approved = await Repair.findOne({
    id: repairMetadata.securityRepairId,
  }).lean();
  assert.equal(approved.projectId.toString(), projectId);
  assert.equal(approved.actor, actor);
  const canonical = await repairs.bindSecurityRepair(
    projectId,
    actor,
    approved.id,
    String(session._id),
    "fixture-security-generation",
  );
  await repairs.admitSecurityRepair(approved.id,actor,String(session._id));
  await assert.rejects(()=>repairs.admitSecurityRepair(approved.id,actor,String(session._id)),/already started/);
  assert.equal(canonical.message, "Fix 1 selected security issue.");
  await repairs.bindSecurityRepair(
    projectId,
    actor,
    approved.id,
    String(session._id),
    "fixture-security-generation",
  );
  await assert.rejects(
    () =>
      repairs.bindSecurityRepair(
        projectId,
        actor,
        approved.id,
        String(session._id),
        "another-generation",
      ),
    /another repair/,
  );
  await assert.rejects(
    () =>
      repairs.bindSecurityRepair(
        projectId,
        "another-owner",
        approved.id,
        String(session._id),
        "fixture-security-generation",
      ),
    /unavailable/,
  );
  await assert.rejects(
    () =>
      repairs.bindSecurityRepair(
        projectId,
        actor,
        approved.id,
        String(new mongoose.Types.ObjectId()),
        "fixture-security-generation",
      ),
    /chat does not belong/,
  );
  const { createAppDatabaseTools } = await import(
    "../server/tools/AppDatabaseTools.ts"
  );
  const repairTools = createAppDatabaseTools(
    `project-${project.aiProjectId}`,
    actor,
    String(session._id),
  );
  const fetchTool = repairTools.find(
    (t) => t.name === "get_app_security_findings",
  );
  const manageTool = repairTools.find(
    (t) => t.name === "manage_app_security_finding",
  );
  const fetched = await fetchTool.execute({ repairId: approved.id });
  assert.equal(fetched.findings.length, 1);
  const itemId = fetched.findings[0].id;
  const detail = await manageTool.execute({
    repairId: approved.id,
    findingId: itemId,
    action: "inspect",
  });
  assert.ok(detail.finding.evidence);
  const outcome = await manageTool.execute({
    repairId: approved.id,
    findingId: itemId,
    action: "record_result",
    outcome: "unresolved",
    reason: "Fixture checks only; no real app edits.",
  });
  assert.equal(outcome.independentlyVerified, false);
  await assert.rejects(
    () =>
      manageTool.execute({
        repairId: approved.id,
        findingId: "unselected",
        action: "inspect",
      }),
    /outside/,
  );
  await assert.rejects(
    () =>
      repairs.fetchSecurityRepair(projectId, actor, "wrong-chat", approved.id),
    /unavailable/,
  );
  await assert.rejects(
    () =>
      repairs.fetchSecurityRepair(
        String(p2),
        actor,
        String(session._id),
        approved.id,
      ),
    /unavailable/,
  );
  await Repair.updateOne(
    { id: approved.id },
    { $set: { expiresAt: new Date(Date.now() - 1000) } },
  );
  await assert.rejects(
    () => fetchTool.execute({ repairId: approved.id }),
    /unavailable/,
  );
  pass(
    "Owner-confirmed repairs use short chat text, immutable scoped selections and real fetch/manage tools; expiry, replay and cross-scope access fail",
  );
  pass(
    "Real Chromium UI persists progress across reload and sends a fix only after explicit review/submit",
  );
  await page.getByText("Up to date", { exact: true }).waitFor();
  await page.getByRole("button", { name: /^Secrets & credentials/ }).click();
  assert.equal(
    await page
      .getByRole("checkbox", { name: /Select Credential material/ })
      .isVisible(),
    false,
  );
  await page.getByRole("button", { name: /^Secrets & credentials/ }).click();
  await page
    .getByRole("region", { name: "Security findings", exact: true })
    .locator("article details summary")
    .first()
    .click();
  await page
    .getByRole("button", { name: /^Open finding details: Credential material/ })
    .click();
  await page.getByRole("heading", { name: "Evidence", exact: true }).waitFor();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("button", { name: "Clear selection", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Try to fix all", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Choose a model for this fix" })
    .waitFor();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  pass(
    "Grouped findings collapse, open evidence details and prepare individual/selected/all fixes without silent model submission",
  );
  assert.equal(await page.getByTestId("sent-fix").innerText(), explicitFix);
  const dependenciesPanel = page.getByRole("region", {
    name: "Project dependencies",
    exact: true,
  });
  await dependenciesPanel
    .getByRole("button", { name: "Review", exact: true })
    .click();
  await dependenciesPanel
    .getByRole("button", { name: "Scan dependencies", exact: true })
    .click();
  await dependenciesPanel
    .getByText("13 packages · 1 known issue", { exact: true })
    .waitFor();
  await dependenciesPanel
    .getByRole("cell", { name: "1.0.0", exact: true })
    .first()
    .waitFor();
  await dependenciesPanel
    .getByText("Synthetic dependency advisory", { exact: true })
    .count()
    .then((n) => assert.equal(n, 1));
  const downloadPromise = page.waitForEvent("download");
  await dependenciesPanel
    .getByRole("button", { name: "Download list" })
    .click();
  const downloaded = await downloadPromise;
  const exported = JSON.parse(await readFile(await downloaded.path(), "utf8"));
  assert.equal(exported.packages[0].name, "fixture-public-package");
  assert.equal(exported.packages[0].issues.length, 1);
  assert.ok(!JSON.stringify(exported).includes("resolved"));
  assert.equal(exported.packages.length, 13);
  const packageViewport = await page
    .getByRole("region", {
      name: "Scrollable dependency packages",
      exact: true,
    })
    .evaluate((el) => ({ height: el.clientHeight, total: el.scrollHeight }));
  assert.ok(
    packageViewport.height <= 296 &&
      packageViewport.total > packageViewport.height,
  );
  await dependenciesPanel
    .getByRole("button", { name: "Try to fix all dependency issues" })
    .click();
  await page
    .getByRole("dialog", { name: "Choose a model for this fix" })
    .waitFor();
  assert.equal(
    await page.getByRole("textbox", { name: "Security fix request" }).count(),
    0,
  );
  await page
    .getByRole("dialog")
    .getByText(/Fix project dependency issues/)
    .waitFor();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  pass(
    "Actual dependency routes scan immutable archived manifests, render advisories, export JSON and prepare a model-selected bulk repair",
  );
  assert.equal(await page.getByTestId("sent-fix").innerText(), explicitFix);
  await dependenciesPanel.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: path.join(directory, "security-dependencies-desktop.png"),
    fullPage: false,
  });
  const currentDependencies = await dependencyService.dependencyAuditState(
    projectId,
    true,
  );
  const depSelection = {
    id: randomUUID(),
    kind: "dependencies",
    scanId: currentDependencies.audit.id,
  };
  const depRepair = await repairs.createSecurityRepair(
    projectId,
    actor,
    depSelection,
  );
  assert.equal(
    (await repairs.createSecurityRepair(projectId, actor, depSelection)).id,
    depRepair.id,
  );
  await assert.rejects(
    () =>
      repairs.createSecurityRepair(projectId, actor, {
        ...depSelection,
        kind: "verification",
        scanId: id,
      }),
    /already used|older version/,
  );
  await repairs.bindSecurityRepair(
    projectId,
    actor,
    depRepair.id,
    String(session._id),
    "fixture-dependency-generation",
  );
  assert.equal(
    (
      await repairs.fetchSecurityRepair(
        projectId,
        actor,
        String(session._id),
        depRepair.id,
      )
    ).kind,
    "dependencies",
  );
  assert.match(
    (
      await repairs.manageSecurityRepair(
        projectId,
        actor,
        String(session._id),
        {
          repairId: depRepair.id,
          findingId: "dependencies",
          action: "inspect",
        },
      )
    ).finding.evidence,
    /package.json and its lockfile/,
  );
  await page
    .getByRole("button", { name: "Review incomplete checks", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Choose a model for this fix" })
    .waitFor();
  await page.getByRole("button", { name: /Select AI model:/ }).click();
  await page.getByRole("menuitem", { name: /OpenCode Go/ }).hover();
  await page.getByRole("menuitem", { name: "GLM-5.3", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByText(/BYOK.*UI fixture reference/)
    .waitFor();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.reload();
  await page
    .getByRole("button", { name: "Review incomplete checks", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Select AI model: GLM-5.3", exact: true })
    .waitFor();
  await page
    .getByRole("dialog")
    .getByText(/BYOK.*UI fixture reference/)
    .waitFor();
  await page.screenshot({
    path: path.join(directory, "security-fix-model-dialog.png"),
    fullPage: false,
  });
  await page.getByRole("button", { name: "Start fix", exact: true }).click();
  await page
    .getByText("Explicitly sent: Review incomplete security checks.", {
      exact: true,
    })
    .waitFor();
  const verificationMetadata = JSON.parse(
    await page.getByTestId("fix-metadata").innerText(),
  );
  await repairs.bindSecurityRepair(
    projectId,
    actor,
    verificationMetadata.securityRepairId,
    String(session._id),
    "fixture-verification-generation",
  );
  const verificationContext = await repairs.fetchSecurityRepair(
    projectId,
    actor,
    String(session._id),
    verificationMetadata.securityRepairId,
  );
  assert.equal(verificationContext.kind, "verification");
  assert.ok(verificationContext.findings.length > 0);
  pass(
    "Dependency and incomplete-check repairs use focused tools, explicit model/key labels and remembered choices across reload",
  );
  if (process.env.BUMP_SECURITY_VISUAL_HOLD_MS) {
    console.log(`SECURITY_VISUAL_URL ${origin}/?project=${projectId}`);
    await new Promise((resolve) =>
      setTimeout(
        resolve,
        Math.min(300000, Number(process.env.BUMP_SECURITY_VISUAL_HOLD_MS)),
      ),
    );
  }
  state = await service.appSecurityState(projectId, true);
  const latest = state.scans[0];
  await Project.updateOne(
    { _id: projectId },
    { $set: { checkpointGeneration: "2" } },
  );
  await assert.rejects(
    () => dependencyService.dependencyFixContext(projectId, newerAudit.id),
    /outdated/,
  );
  assert.equal(
    (await service.appSecurityState(projectId, true)).scans[0].stale,
    true,
  );
  await assert.rejects(
    () => service.securityFixContext(projectId, latest.id, [findingId]),
    /older version/,
  );
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.getByText(/Older app version/).waitFor();
  await page
    .getByRole("button", { name: "Try to fix all", exact: true })
    .isDisabled()
    .then((disabled) => assert.equal(disabled, true));
  await page.screenshot({
    path: path.join(directory, "security-desktop.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: path.join(directory, "security-mobile.png"),
    fullPage: true,
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  assert.deepEqual(errors, []);
  pass(
    "Source changes mark results stale, block outdated fix requests and fit mobile without horizontal overflow",
  );
  await writeFile(
    path.join(directory, "report.json"),
    JSON.stringify({ checks }, null, 2),
  );
  console.log(`Completed ${checks.length} local scan/UI acceptance groups.`);
  if (process.env.BUMP_SECURITY_VISUAL_HOLD_MS) {
    console.log(`SECURITY_VISUAL_URL ${origin}/?project=${projectId}`);
    await new Promise((resolve) =>
      setTimeout(
        resolve,
        Math.min(600000, Number(process.env.BUMP_SECURITY_VISUAL_HOLD_MS)),
      ),
    );
  }
} finally {
  globalThis.fetch = originalFetch;
  await browser?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  if (bucket && paths)
    await Promise.all([
      bucket.file(paths.bundle).delete({ ignoreNotFound: true }),
      bucket.file(paths.archive).delete({ ignoreNotFound: true }),
    ]);
  if (cleanupProjectId) {
    const { closeDatabasePools, createDatabaseControlClient } = await import(
        "../server/services/app-database/postgres.ts"
      ),
      { projectNames, quoteIdentifier: q } = await import(
        "../server/services/app-database/config.ts"
      );
    await closeDatabasePools();
    const names = projectNames(cleanupProjectId);
    assert.match(names.database, /^bump_sec_[a-f0-9]{6}_[a-f0-9]{24}$/);
    const control = await createDatabaseControlClient();
    await control.connect();
    try {
      await control.query(
        `DROP DATABASE IF EXISTS ${q(names.database)} WITH (FORCE)`,
      );
      for (const role of [
        names.runtime,
        names.manager,
        names.auth,
        names.owner,
      ])
        await control.query(`DROP ROLE IF EXISTS ${q(role)}`);
    } finally {
      await control.end();
    }
  }
  if (mongoose.connection.readyState === 1) {
    assert.match(
      mongoose.connection.name,
      /^bump_security_fixture_[a-f0-9]{12}$/,
    );
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
  // Main services are not started by this isolated harness.
}
process.exit(0);
