// Real local services + isolated headless browser. Never uses a signed-in human profile.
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
import { localEnvironment } from "./local-env.mjs";
Object.assign(process.env, localEnvironment());
if (
  process.env.BUMP_LOCAL_MODE !== "true" ||
  process.env.NODE_ENV === "production"
)
  throw new Error("Explicit local development mode required.");
for (const key of ["MONGODB_URI", "BUMP_DATABASE_ADMIN_URL"])
  if (!["127.0.0.1", "localhost"].includes(new URL(process.env[key]).hostname))
    throw new Error("UI fixtures require local loopback stores.");
process.env.BUMP_DATABASE_NAMESPACE = `bump_ui_${randomBytes(3).toString("hex")}`;
process.env.BUMP_DATABASE_UI_FIXTURE = "true";
const mongoDatabase = `bump_database_ui_${randomBytes(6).toString("hex")}`,
  directory = path.resolve(".local/database-ui-artifacts");
await mkdir(directory, { recursive: true });
let server, browser, projectId, stopOperations, stopWorkloads, uiPage;
const checks = [];
const pass = (message) => {
  checks.push(message);
  console.log(`PASS ${message}`);
};
try {
  await build({
    entryPoints: ["dev/fixtures/database-workspace.tsx"],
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
    {
      from: path.resolve("src/app/globals.css"),
      to: path.join(directory, "fixture.css"),
    },
  );
  await writeFile(path.join(directory, "fixture.css"), css.css);
  await mongoose.connect(process.env.MONGODB_URI, { dbName: mongoDatabase });
  const { default: Project } = await import(
    "../server/models/ProjectMetadata.mongoose.ts"
  );
  const project = await Project.create({
    workspaceId: new mongoose.Types.ObjectId(),
    userId: "local|owner",
    creatorId: "local|owner",
    name: "Isolated Database UI Fixture",
    aiProjectId: new mongoose.Types.ObjectId(),
    projectPath: "test/database-ui",
    publishedUrl: "http://ui.published.bump.localhost:3102/",
    publishVisibility: "public",
  });
  projectId = String(project._id);
  const { ensureProjectBackend } = await import(
    "../server/services/app-database/service.ts"
  );
  await ensureProjectBackend(projectId);
  const { AppUser, AppAuthSettings } = await import(
    "../server/services/app-auth/store.ts"
  );
  await AppAuthSettings.create({
    projectId,
    methods: ["email", "bump"],
    signupEnabled: true,
  });
  const user = await AppUser.create({
    projectId,
    email: "fixture-owner@example.test",
    name: "Fixture Owner",
    methods: ["email"],
    emailVerifiedAt: new Date(),
    lastSignInAt: new Date(),
  });
  const { applyDatabaseMigration } = await import(
    "../server/services/app-database/schema.ts"
  );
  await applyDatabaseMigration(
    projectId,
    [
      {
        name: "notes",
        access: "private",
        columns: [
          { name: "content", type: "text", nullable: false },
          { name: "optional", type: "text", nullable: true },
          {
            name: "updated_at",
            type: "timestamp",
            nullable: false,
            default: { generated: "now" },
            onUpdate: "now",
          },
        ],
      },
    ],
    0,
  );
  const { withProjectTransaction } = await import(
    "../server/services/app-database/postgres.ts"
  );
  const accessSchema = await import(
    "../server/services/app-database/schema.ts"
  );
  const { planDatabaseAccess } = await import(
    "../server/services/app-database/access.ts"
  );
  const communityTables = accessSchema.parseTableDefinitions([
    {
      name: "community_posts",
      access: "member_read",
      columns: [{ name: "body", type: "text", nullable: false }],
    },
  ]);
  const communitySchema = await accessSchema.getDatabaseSchema(projectId);
  const communityPlan = planDatabaseAccess(
    projectId,
    "local|owner",
    communityTables,
    communitySchema,
    {
      expectedRevision: communitySchema.revision,
      purpose:
        "Signed-in members share community posts; authors retain edit ownership.",
      expectations: [
        {
          table: "community_posts",
          actor: "owner",
          action: "select",
          allowed: true,
        },
        {
          table: "community_posts",
          actor: "other_member",
          action: "select",
          allowed: true,
        },
        {
          table: "community_posts",
          actor: "anonymous",
          action: "select",
          allowed: false,
        },
        {
          table: "community_posts",
          actor: "other_member",
          action: "update",
          allowed: false,
        },
      ],
    },
  );
  await applyDatabaseMigration(
    projectId,
    communityTables,
    communitySchema.revision,
    { planId: communityPlan.planId, actor: "local|owner" },
  );
  const customTables = accessSchema.parseTableDefinitions([
    {
      name: "custom_records",
      access: "private",
      columns: [
        { name: "body", type: "text", nullable: false },
        {
          name: "status",
          type: "text",
          nullable: false,
          default: "draft",
          allowedValues: ["draft", "published"],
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
      writable: { insert: ["body", "status"], update: ["body"] },
    },
  ]);
  const customSchema = await accessSchema.getDatabaseSchema(projectId);
  const customPlan = planDatabaseAccess(
    projectId,
    "local|owner",
    customTables,
    customSchema,
    {
      expectedRevision: customSchema.revision,
      purpose:
        "Owner-authored records with public publication rules and immutable status fields in this disposable UI fixture.",
      expectations: [
        ["owner", "select", true],
        ["other_member", "select", false],
        ["anonymous", "select", false],
        ["other_member", "update", false],
      ].map(([actor, action, allowed]) => ({
        table: "custom_records",
        actor,
        action,
        allowed,
        scenario:
          actor === "owner"
            ? "Unpublished draft authored by this member"
            : "Unpublished draft authored by someone else",
      })),
    },
  );
  await applyDatabaseMigration(projectId, customTables, customSchema.revision, {
    planId: customPlan.planId,
    actor: "local|owner",
  });
  await withProjectTransaction(projectId, "manager", async (client) => {
    await client.query(
      "INSERT INTO app.notes(content,user_id) SELECT 'Fixture note '||n,$1 FROM generate_series(1,62) n",
      [String(user._id)],
    );
  });
  const { deployFunction } = await import(
    "../server/services/app-functions/registry.ts"
  );
  await deployFunction(
    projectId,
    {
      name: "fixture_function",
      source:
        'export default async(input,context)=>({ok:true,count:(await context.data({table:"notes",action:"select",limit:2})).rowCount})',
      sourcePath: "bump/functions/fixture_function.mjs",
      auth: "member",
      userScopes: [{ table: "notes", actions: ["select"] }],
      serviceScopes: [{ table: "notes", actions: ["select"] }],
      expectedRevision: 0,
    },
    "local|owner",
  );
  const { configureJob } = await import(
    "../server/services/app-functions/jobs.ts"
  );
  await configureJob(projectId, {
    name: "fixture_job",
    functionName: "fixture_function",
    schedule: "*/5 * * * *",
    timeZone: "UTC",
    enabled: false,
    input: {},
    maxAttempts: 3,
    expectedRevision: 0,
  });
  const app = express();
  app.use(express.json({ limit: "512kb" }));
  const token = `fixture-${randomBytes(24).toString("hex")}`;
  let role = "owner";
  app.get("/api/auth/token", (_req, res) => res.json({ token }));
  const authorize = async (req, res, next) => {
    if (req.headers.authorization !== `Bearer ${token}`)
      return res.status(401).json({ error: "Fixture token required." });
    if (String(req.params.id) !== String(project.aiProjectId))
      return res.status(404).json({ error: "Fixture project only." });
    req.project = project;
    req.userId = "local|owner";
    req.userProjectRole = role;
    next();
  };
  app.use(
    "/api/projects/:id/database",
    authorize,
    (await import("../server/routes/projectDatabaseRoutes.ts")).default,
  );
  app.use(
    "/api/projects/:id/users",
    authorize,
    (await import("../server/routes/projectUsersRoutes.ts")).default,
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
  const origin = `http://127.0.0.1:${server.address().port}`;
  stopOperations = (
    await import("../server/services/app-database/operations.ts")
  ).startBackendOperations();
  stopWorkloads = (
    await import("../server/services/app-functions/maintenance.ts")
  ).startAppWorkloadMaintenance();
  browser = await chromium.launch({
    headless: true,
    ...(process.env.BUMP_TEST_BROWSER_CHANNEL === "chrome" ||
    process.platform === "win32"
      ? { channel: "chrome" }
      : {}),
  });
  console.log(`Acceptance browser: ${browser.version()}`);
  const context = await browser.newContext({
    viewport: { width: 1280, height: 1000 },
    acceptDownloads: true,
  });
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  const page = await context.newPage(),
    errors = [];
  async function saveInlineSuccessfully(field) {
    const mutation = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response.url().includes("/database/tables/notes/rows/"),
    );
    const refreshed = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.url().includes("/database/tables/notes/rows?"),
    );
    await page.getByRole("button", { name: "Save", exact: true }).click();
    assert.equal((await mutation).status(), 200);
    await (await refreshed).finished();
    await page
      .getByLabel(`Edit ${field}`, { exact: true })
      .waitFor({ state: "hidden" });
    await page.getByText("Field saved.", { exact: true }).waitFor();
  }
  uiPage = page;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (response.url().startsWith(origin + "/api/") && response.status() >= 400)
      void response
        .text()
        .then((body) =>
          console.log(
            "Fixture API error",
            new URL(response.url()).pathname,
            response.status(),
            body.slice(0, 300),
          ),
        )
        .catch(() => {}); // The browser may close during fixture teardown.
  });
  await page.goto(`${origin}/?project=${project.aiProjectId}`);
  await page
    .getByRole("heading", { name: "Database", exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: /^notes(?:\s|$)/ })
    .click();
  await page
    .getByText(/^Fixture note \d+$/)
    .first()
    .waitFor();
  await page.screenshot({
    path: path.join(directory, "dark-record-grid.png"),
    fullPage: true,
  });
  const managedCell = page.locator("tbody tr").first().locator("td").nth(6);
  assert.ok(await managedCell.textContent());
  assert.equal(await managedCell.getAttribute("tabindex"), null);
  await managedCell.dblclick();
  assert.equal(
    await page.getByLabel("Edit updated_at", { exact: true }).count(),
    0,
  );
  pass(
    "Server-managed timestamp cells remain readable and cannot open inline editing",
  );
  await page
    .getByText(/^Fixture note \d+$/)
    .first()
    .dblclick();
  await page
    .getByLabel("Edit content", { exact: true })
    .fill("Inline fixture updated");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Inline fixture updated", { exact: true }).waitFor();
  assert.equal(
    Number(
      (
        await withProjectTransaction(projectId, "manager", (client) =>
          client.query("SELECT count(*) FROM app.notes WHERE content=$1", [
            "Inline fixture updated",
          ]),
        )
      ).rows[0].count,
    ),
    1,
  );
  await page.getByLabel("Rows per page", { exact: true }).selectOption("10");
  await page.getByText(/1–10 of 62|1–10.*62|1 – 10.*62/).waitFor();
  pass("Real grid reads, inline optimistic save and server pagination");
  let editedRow = page
    .getByRole("row")
    .filter({ hasText: "Inline fixture updated" });
  const headings = await page.locator("thead th").allTextContents(),
    optionalColumn = headings.findIndex((value) => value.includes("optional"));
  assert.ok(optionalColumn >= 0);
  await editedRow.locator("td").nth(optionalColumn).dblclick();
  await page.getByLabel("SQL NULL", { exact: true }).uncheck();
  await page.getByLabel("Edit optional", { exact: true }).fill("");
  await saveInlineSuccessfully("optional");
  const savedEmpty = await withProjectTransaction(
    projectId,
    "manager",
    (client) =>
      client.query("SELECT id,optional FROM app.notes WHERE content=$1", [
        "Inline fixture updated",
      ]),
  );
  assert.equal(savedEmpty.rows[0].optional, "");
  editedRow = page
    .getByRole("row")
    .filter({ hasText: "Inline fixture updated" });
  await editedRow.locator("td").nth(optionalColumn).dblclick();
  await page.getByLabel("SQL NULL", { exact: true }).check();
  await saveInlineSuccessfully("optional");
  assert.equal(
    (
      await withProjectTransaction(projectId, "manager", (client) =>
        client.query("SELECT optional FROM app.notes WHERE id=$1", [
          savedEmpty.rows[0].id,
        ]),
      )
    ).rows[0].optional,
    null,
  );
  const currentRow = page
    .getByRole("row")
    .filter({ hasText: "Inline fixture updated" });
  await currentRow
    .getByText("Inline fixture updated", { exact: true })
    .dblclick();
  await page
    .getByLabel("Edit content", { exact: true })
    .fill("Stale overwrite attempt");
  const concurrentUpdate = await withProjectTransaction(
    projectId,
    "manager",
    (client) =>
      client.query("UPDATE app.notes SET content=$1 WHERE id=$2", [
        "External concurrent edit",
        savedEmpty.rows[0].id,
      ]),
  );
  assert.equal(concurrentUpdate.rowCount, 1);
  const conflictResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      response.url().includes(`/rows/${savedEmpty.rows[0].id}`),
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const rejectedWrite = await conflictResponse;
  const rejectedInput = rejectedWrite.request().postDataJSON();
  assert.equal(rejectedInput.expected.content, "Inline fixture updated");
  assert.match(rejectedInput.expectedVersion, /^\d+$/);
  assert.equal(rejectedWrite.status(), 409);
  await page
    .getByRole("alert")
    .filter({ hasText: /changed|conflict|refresh/i })
    .waitFor();
  assert.equal(
    (
      await withProjectTransaction(projectId, "manager", (client) =>
        client.query("SELECT content FROM app.notes WHERE id=$1", [
          savedEmpty.rows[0].id,
        ]),
      )
    ).rows[0].content,
    "External concurrent edit",
  );
  await page
    .getByRole("button", { name: "Refresh records", exact: true })
    .click();
  await page.getByText("External concurrent edit", { exact: true }).waitFor();
  pass(
    "Explicit SQL NULL and empty text round-trip; stale concurrent row update is rejected",
  );
  await page.getByLabel("Filter column").selectOption("content");
  await page.getByLabel("Filter operator").selectOption("contains");
  await page.getByLabel("Filter value").fill("Fixture note");
  await page.getByRole("button", { name: "Add filter", exact: true }).click();
  await page.getByText(/1–10 of 61|1–10.*61|1 – 10.*61/).waitFor();
  await page.getByText("Columns", { exact: true }).click();
  for (const label of ["id", "optional", "created_at", "user_id", "updated_at"])
    await page.getByRole("checkbox", { name: label, exact: true }).uncheck();
  await page.getByRole("button", { name: "Export all matching rows" }).click();
  await page.getByText(/^csv · succeeded$/).waitFor({ timeout: 30000 });
  const filteredDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download data" }).click();
  const filteredPath = path.join(directory, "filtered-all-matching.csv.gz");
  await (await filteredDownload).saveAs(filteredPath);
  const { gunzipSync } = await import("node:zlib");
  const csvText = gunzipSync(await readFile(filteredPath)).toString("utf8");
  assert.equal(csvText.trim().split(/\r?\n/).length, 62);
  assert.equal(csvText.split(/\r?\n/)[0].replace(/^\uFEFF/, ""), '"content"');
  assert.equal(csvText.includes("External concurrent edit"), false);
  pass(
    "Filtered all-matching CSV downloads the selected column across every result page",
  );
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "SQL editor", exact: true }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByRole("cell", { name: "1", exact: true }).waitFor();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export displayed CSV" }).click();
  await (await download).saveAs(path.join(directory, "query-result.csv"));
  assert.match(
    await readFile(path.join(directory, "query-result.csv"), "utf8"),
    /ready/,
  );
  await page.getByLabel("SQL execution mode").selectOption("schema");
  await page
    .getByLabel("SQL query", { exact: true })
    .fill("CREATE TABLE app.ui_created(value text)");
  await page
    .getByRole("button", { name: "Review schema change", exact: true })
    .click();
  await page.getByRole("dialog").waitFor();
  await page
    .getByRole("button", { name: "Apply migration", exact: true })
    .click();
  await page.getByText(/Managed schema updated to revision/).waitFor();
  pass("Actual SQL results/CSV and reviewed managed schema migration");
  await page.getByLabel("SQL execution mode").selectOption("read");
  await page
    .getByLabel("SQL query", { exact: true })
    .fill("SELECT * FROM app.no");
  await page.getByLabel("SQL query", { exact: true }).press("Control+Space");
  await page.getByRole("option", { name: "app.notes", exact: true }).waitFor();
  await page.getByLabel("SQL query", { exact: true }).press("Enter");
  assert.equal(
    await page.getByLabel("SQL query", { exact: true }).inputValue(),
    "SELECT * FROM app.notes",
  );
  await page.getByLabel("SQL query", { exact: true }).press("Control+Space");
  await page.getByRole("listbox", { name: "SQL schema suggestions" }).waitFor();
  await page.getByLabel("SQL query", { exact: true }).press("Escape");
  await page
    .getByRole("listbox", { name: "SQL schema suggestions" })
    .waitFor({ state: "hidden" });
  pass(
    "SQL schema suggestions insert a managed table and dismiss from the keyboard",
  );
  await page.getByRole("button", { name: "Users", exact: true }).click();
  await page
    .getByText("fixture-owner@example.test", { exact: true })
    .first()
    .waitFor();
  const day = page.getByRole("button", { name: /: 0 new users$/ }).first(),
    bounds = await day.boundingBox();
  assert.ok(bounds);
  await page.mouse.move(bounds.x + bounds.width * 0.25, bounds.y + 45);
  const tooltip = page.getByRole("tooltip");
  await tooltip.waitFor();
  assert.match(await tooltip.innerText(), /New users\s+0/i);
  const first = await tooltip.boundingBox();
  await page.mouse.move(bounds.x + bounds.width * 0.75, bounds.y + 85);
  await page.waitForTimeout(100);
  const second = await tooltip.boundingBox();
  assert.ok(first.x !== second.x || first.y !== second.y);
  await page.screenshot({
    path: path.join(directory, "signup-real-hover.png"),
    fullPage: true,
  });
  await day.focus();
  await page.keyboard.press("ArrowRight");
  await tooltip.waitFor();
  await page.keyboard.press("Escape");
  await tooltip.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 390, height: 844 });
  await day.scrollIntoViewIfNeeded();
  await day.click();
  await tooltip.waitFor();
  const small = await tooltip.boundingBox();
  assert.ok(small.x >= 0 && small.x + small.width <= 390);
  await page.screenshot({
    path: path.join(directory, "signup-mobile-pinned.png"),
    fullPage: true,
  });
  pass(
    "Unpressed mouse hover tracks within a zero-count day; keyboard navigation/Escape and narrow-screen pin/clamping",
  );
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page
    .getByText("fixture-owner@example.test", { exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Revoke all sessions" }).waitFor();
  await page.screenshot({
    path: path.join(directory, "user-detail.png"),
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Data", exact: true }).click();
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Backups", exact: true }).click();
  await page
    .getByRole("button", { name: "Create backup", exact: true })
    .click();
  await page.getByText(/^Complete ·/).waitFor({ timeout: 30000 });
  pass("Real safe account details and background backup completion/history");
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Policies", exact: true }).click();
  await page.getByLabel("Policy table").selectOption("notes");
  await page.getByLabel("Policy command").selectOption("SELECT");
  await page
    .locator("summary")
    .filter({ hasText: "Members read their own records" })
    .click();
  await page.getByText(/USING decides/).waitFor();
  await page.screenshot({
    path: path.join(directory, "rls-policies.png"),
    fullPage: true,
  });
  pass(
    "Real grouped RLS policy command filters and expanded technical expressions",
  );
  await page.getByLabel("Policy table").selectOption("community_posts");
  await page
    .locator("summary")
    .filter({ hasText: "Members read shared records" })
    .click();
  await page.getByText(/auth.uid\(\) IS NOT NULL/).waitFor();
  await page.getByText(/Access intent recorded at revision/).waitFor();
  await page.screenshot({
    path: path.join(directory, "shared-member-policies.png"),
    fullPage: true,
  });
  pass(
    "Shared member policy audience, recorded access intent and actual enforced SQL expression in the Data UI",
  );
  await page.getByLabel("Policy table").selectOption("custom_records");
  await page
    .locator("summary")
    .filter({ hasText: "Custom access rules and writable fields" })
    .click();
  await page.getByText(/Omitted commands deny access/).waitFor();
  await page
    .locator("summary")
    .filter({ hasText: "Custom select access" })
    .click();
  await page.getByText("Determined by custom rule", { exact: true }).waitFor();
  assert.equal(
    await page.getByText("Anyone can read", { exact: true }).count(),
    0,
  );
  await page.screenshot({
    path: path.join(directory, "custom-rls-policies.png"),
    fullPage: true,
  });
  pass(
    "Custom policy model, immutable writable-field lists, accurate audience labels and actual expanded PostgreSQL predicates render together",
  );
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Edge functions", exact: true })
    .click();
  await page
    .getByRole("button", { name: "fixture_function", exact: true })
    .click();
  await page
    .getByText(new RegExp(`/api/app-functions/${projectId}/fixture_function`))
    .waitFor();
  await page
    .getByRole("button", { name: "Test invocation", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Run real test", exact: true })
    .click();
  await page.getByText(/"ok": true/).waitFor({ timeout: 25000 });
  await page.keyboard.press("Escape");
  await page.screenshot({
    path: path.join(directory, "functions-real-invocation.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Jobs", exact: true }).click();
  await page.getByRole("button", { name: "fixture_job", exact: true }).click();
  await page.getByRole("button", { name: "Run now", exact: true }).click();
  await page.getByRole("button", { name: "Queue run", exact: true }).click();
  const { AppJobOccurrence } = await import(
    "../server/models/AppJob.mongoose.ts"
  );
  let succeeded = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    if (await AppJobOccurrence.exists({ projectId, status: "succeeded" })) {
      succeeded = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.equal(succeeded, true);
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.getByRole("cell", { name: "succeeded", exact: true }).waitFor();
  await page.screenshot({
    path: path.join(directory, "jobs-real-occurrence.png"),
    fullPage: true,
  });
  pass(
    "Canonical function endpoint, real isolated test invocation and durable manual Job completion/history",
  );
  await page.getByRole("button", { name: "Users", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Minimum password length").fill("14");
  await page.getByLabel("Email proof", { exact: true }).selectOption("code");
  await page.getByLabel("Email code digits").fill("8");
  await page.getByLabel("Allow anonymous users to sign in").check();
  // Successful intent dispatch replaces the intermediate saved notice immediately.
  const settingsSaved = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname ===
        `/api/projects/${project.aiProjectId}/users/settings`,
  );
  await page
    .getByRole("button", { name: "Save settings", exact: true })
    .click();
  assert.equal((await settingsSaved).status(), 200);
  await page
    .getByText("Sign-in update sent to the builder.", { exact: true })
    .waitFor();
  const configured = await AppAuthSettings.findOne({ projectId });
  assert.equal(configured.accountPolicy.passwordMinLength, 14);
  assert.equal(configured.accountPolicy.emailDelivery, "code");
  assert.equal(configured.allowAnonymous, true);
  await page.getByText(/Queued app change:/).waitFor();
  pass(
    "Actual versioned auth policy/OTP/guest settings persist and dispatch the app-update intent",
  );
  const touchContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  await touchContext.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  const touchPage = await touchContext.newPage();
  await touchPage.goto(`${origin}/?project=${project.aiProjectId}`);
  await touchPage.getByRole("button", { name: "Users", exact: true }).tap();
  await touchPage
    .getByRole("button", { name: /: 0 new users$/ })
    .first()
    .tap();
  await touchPage.getByRole("tooltip").waitFor();
  await touchPage.screenshot({
    path: path.join(directory, "signup-real-touch.png"),
    fullPage: true,
  });
  await touchContext.close();
  pass("Actual touch pointer pins signup tooltip in a mobile browser context");
  await page.getByRole("button", { name: "Data", exact: true }).click();
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Secrets", exact: true }).click();
  await page.getByRole("heading", { name: "Secrets", exact: true }).waitFor();
  await page.getByRole("button", { name: "Add secret", exact: true }).click();
  await page.getByLabel("Secret name 1").fill("FIXTURE_API_KEY");
  await page.getByLabel("Secret value 1").fill("local-ui-secret-one");
  await page.getByRole("button", { name: "Add another", exact: true }).click();
  await page.getByLabel("Secret name 2").fill("FIXTURE_SECOND_KEY");
  await page.getByLabel("Secret value 2").fill("local-ui-secret-two");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page
    .getByRole("status")
    .filter({ hasText: "2 secrets saved" })
    .waitFor();
  await page
    .getByRole("cell", { name: "FIXTURE_API_KEY", exact: true })
    .waitFor();
  await page
    .getByRole("cell", { name: "FIXTURE_SECOND_KEY", exact: true })
    .waitFor();
  const { AppProjectSecret } = await import(
    "../server/models/AppProjectSecret.mongoose.ts"
  );
  let browserSecret = await AppProjectSecret.findOne({
    projectId,
    name: "FIXTURE_API_KEY",
  })
    .select("+ciphertext")
    .lean();
  assert.equal(
    JSON.stringify(browserSecret).includes("local-ui-secret-one"),
    false,
  );
  await page
    .getByRole("button", { name: "Actions for FIXTURE_API_KEY" })
    .click();
  await page.getByRole("menuitem", { name: "Replace", exact: true }).click();
  await page.getByLabel("New secret value").fill("local-ui-secret-rotated");
  await page.getByRole("button", { name: "Replace secret" }).click();
  await page
    .getByRole("status")
    .filter({ hasText: "FIXTURE_API_KEY replaced" })
    .waitFor();
  browserSecret = await AppProjectSecret.findOne({
    projectId,
    name: "FIXTURE_API_KEY",
  })
    .select("+ciphertext")
    .lean();
  assert.equal(browserSecret.revision, 2);
  assert.equal(
    JSON.stringify(browserSecret).includes("local-ui-secret-rotated"),
    false,
  );
  const { AppFunctionVersion } = await import(
    "../server/models/AppFunction.mongoose.ts"
  );
  const grantVersion = await AppFunctionVersion.findOne({
    projectId,
    name: "fixture_function",
  }).lean();
  await page.getByRole("button", { name: "Grant access", exact: true }).click();
  await page
    .getByLabel("Secret grant Function version")
    .selectOption(grantVersion.id);
  await page.getByLabel("Reviewed Function source").waitFor();
  await page.getByLabel("FIXTURE_API_KEY", { exact: true }).check();
  await page
    .getByLabel("I reviewed this source and trust it with the selected values.")
    .check();
  await page.getByLabel("Confirm secret grant version").fill(grantVersion.id);
  await page.screenshot({
    path: path.join(directory, "function-secret-review.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Save Function access", exact: true })
    .click();
  await page
    .getByRole("status")
    .filter({ hasText: "Access saved for this immutable version" })
    .waitFor();
  const { AppFunctionSecretGrant } = await import(
    "../server/models/AppFunctionSecretGrant.mongoose.ts"
  );
  const browserGrant = await AppFunctionSecretGrant.findOne({
    projectId,
    version: grantVersion.id,
  }).lean();
  assert.equal(browserGrant.active, true);
  assert.equal(browserGrant.bindings[0].revision, 2);
  assert.equal(
    JSON.stringify(browserGrant).includes("local-ui-secret-rotated"),
    false,
  );
  await page
    .getByRole("button", { name: "Revoke access", exact: true })
    .click();
  await page
    .getByRole("status")
    .filter({ hasText: "Secret access revoked." })
    .waitFor();
  assert.equal(
    (await AppFunctionSecretGrant.findById(browserGrant._id).lean()).active,
    false,
  );
  pass(
    "Owner reviews immutable Function source, grants selected secret revision and revokes access in the browser",
  );
  await page
    .getByRole("button", { name: "Actions for FIXTURE_SECOND_KEY" })
    .click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page.getByLabel("Confirm secret name").fill("FIXTURE_SECOND_KEY");
  await page
    .getByRole("button", { name: "Delete secret", exact: true })
    .click();
  await page
    .getByRole("cell", { name: "FIXTURE_SECOND_KEY", exact: true })
    .waitFor({ state: "hidden" });
  await page.locator('[role="dialog"]').waitFor({ state: "detached" });
  assert.equal(
    await AppProjectSecret.countDocuments({
      projectId,
      name: "FIXTURE_SECOND_KEY",
    }),
    0,
  );
  await page.screenshot({
    path: path.join(directory, "project-secrets.png"),
    fullPage: true,
  });
  pass(
    "Owner Secrets screen adds multiple write-only values, replaces and deletes with exact confirmation",
  );
  const { AppAuthStorage } = await import(
    "../server/models/AppDatabase.mongoose.ts"
  );
  const { listProjectBackups } = await import(
    "../server/services/app-database/backups.ts"
  );
  const recoveryPoint = (await listProjectBackups(projectId))[0];
  assert.ok(recoveryPoint);
  await AppAuthStorage.updateOne(
    { projectId },
    {
      $set: {
        migrating: true,
        recoveryId: randomUUID(),
        recoveryUntil: new Date(Date.now() - 1000),
        recoveryPreviousPaused: false,
        recoveryBackupId: recoveryPoint.id,
      },
    },
  );
  const { pauseBackend, databaseState } = await import(
    "../server/services/app-database/service.ts"
  );
  await pauseBackend(projectId, true, true);
  await page.getByRole("button", { name: "Data", exact: true }).click();
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await page
    .getByRole("heading", { name: "Backend recovery needs attention" })
    .waitFor();
  await page.getByText(recoveryPoint.id, { exact: true }).waitFor();
  await page
    .getByRole("button", { name: "Review interrupted recovery" })
    .click();
  await page.getByRole("button", { name: "Inspect and reconcile" }).click();
  await page.getByText(/previous data was verified/i).waitFor();
  assert.equal((await databaseState(projectId, true)).status, "ready");
  assert.equal(
    (await AppAuthStorage.findOne({ projectId }).lean()).migrating,
    false,
  );
  pass(
    "Expired recovery is visible and explicitly reconciles an uncommitted replacement without replay",
  );
  await page.getByRole("button", { name: "Data", exact: true }).click();
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Backups", exact: true }).click();
  const {AppDatabaseBinding}=await import('../server/models/AppDatabase.mongoose.ts');
  const {accessBuildWarning}=await import('../server/services/app-database/access-warning.ts');
  const {getDatabaseSchema}=await import('../server/services/app-database/schema.ts');
  await AppDatabaseBinding.updateOne({projectId},{$set:{policyWarning:accessBuildWarning(await getDatabaseSchema(projectId),['notes:select:other_member'])}});
  await page.getByRole('button',{name:'Refresh database',exact:true}).click();
  await page.getByText('Website built with database policy warnings',{exact:true}).waitFor();
  await page.getByText('notes:select:other_member',{exact:true}).waitFor();
  await page.screenshot({path:path.join(directory,'database-policy-warning.png'),fullPage:true});
  await AppDatabaseBinding.updateOne({projectId},{$unset:{policyWarning:1}});
  await page.getByRole('button',{name:'Refresh database',exact:true}).click();
  await page.getByText('Website built with database policy warnings',{exact:true}).waitFor({state:'hidden'});
  pass('Owner Data UI persists explicit unresolved-policy warnings and clears them after backend review');
  role = "viewer";
  await page
    .getByRole("button", { name: "Refresh database", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Create backup", exact: true })
    .waitFor({ state: "hidden" });
  pass(
    "Role downgrade removes management controls and privileged retained state",
  );
  assert.deepEqual(errors, []);
  console.log(
    `${checks.length} real browser acceptance groups passed. Screenshots: ${directory}`,
  );
} catch (error) {
  if (uiPage) {
    console.log(
      "Visible fixture errors:",
      await uiPage.getByRole("alert").allTextContents(),
    );
    await uiPage
      .screenshot({ path: path.join(directory, "failure.png"), fullPage: true })
      .catch(() => {});
  }
  throw error;
} finally {
  stopOperations?.();
  stopWorkloads?.();
  await browser?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  if (projectId && mongoose.connection.readyState === 1) {
    const { createStorage } = await import("../server/local/storage.ts"),
      { getProjectsBucketName } = await import(
        "../server/utils/runtimeStorageConfig.ts"
      );
    for (const prefix of [
      "database-backups",
      "database-exports",
      "database-portability",
      "app-functions",
    ])
      await createStorage()
        .bucket(getProjectsBucketName())
        .deleteFiles({ prefix: `${prefix}/${projectId}/` });
    const { closeDatabasePools, createDatabaseControlClient } = await import(
        "../server/services/app-database/postgres.ts"
      ),
      { projectNames, quoteIdentifier: q } = await import(
        "../server/services/app-database/config.ts"
      );
    await closeDatabasePools();
    const names = projectNames(projectId);
    assert.match(names.database, /^bump_ui_[a-f0-9]{6}_[a-f0-9]{24}$/);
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
    assert.equal(mongoose.connection.name, mongoDatabase);
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
}
