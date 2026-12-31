import { readFileSync } from "node:fs";
import { writePreviewManifest } from "../previewManifest.js";
import { createHash } from "node:crypto";
import { platformOrigin } from "../app-auth/policy.js";
import { AppDatabaseError, databaseConfigured } from "./config.js";
import { assertDatabaseVerified } from "./schema.js";
import { requireProjectBackend } from "./service.js";
import type { AppDatabaseSchema } from "../../../src/types/app-database.js";
import { AppDatabaseBinding } from "../../models/AppDatabase.mongoose.js";
import { defaultCommands } from "./definitionExtras.js";
import { canonical } from "./access.js";
import { databaseCapabilityIndex } from "./capabilities.js";
import { MAX_MANAGED_TABLES, MAX_BACKEND_MANIFEST_BYTES } from "./limits.js";
import { columnOptions } from "./column-rules.js";
import { accessTestEvidence, missingAccessTests } from "./access-tests.js";
import { inspectDatabaseQueries } from "./source-queries.js";
import { UI_TEST_FILE, validateDatabaseUiContract } from "./ui-contract.js";
import {
  accessBuildWarning,
  approvedAccessWarning,
  type AccessBuildWarning,
} from "./access-warning.js";
import {
  prepareFunctionBuild,
  verifyFunctionRequirements,
  type FunctionRequirement,
} from "../app-functions/source.js";
const root = "src/integrations/bump-database";
const marker = "// Bump-managed application database v1.";
export interface SourceRunner {
  listFiles(
    project: string,
    path: string,
    recursive?: boolean,
  ): Promise<string[]>;
  readFile(project: string, path: string): Promise<string>;
  writeFile(project: string, path: string, content: string): Promise<unknown>;
}
export interface BackendManifest {
  version: 1;
  projectId: string;
  origin: string;
  schema: AppDatabaseSchema;
  functions?: FunctionRequirement[];
  sourceQueries?: ReturnType<typeof inspectDatabaseQueries>;
  policyWarning?: AccessBuildWarning;
}
export const BACKEND_MANIFEST = "bump-backend.json";
export const clientSource = readFileSync(
  new URL("./client-template.ts.txt", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");
const legacyClientHashes = new Set([
  "e86a7a07464e529168d7de6368da85599c634edccfc5d3003bf503ef4512f0c3",
  "d184ed71f4b5fd118d951e6f60fe6728c686c40cf0a931448bdb92b84c0f7b07",
  "476d3509045b0b4585edf1106ba919ff07d731b49e96c25dd789c39758dcffbf",
]);
const legacyClient = (source: string) =>
  legacyClientHashes.has(
    createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex"),
  );
const configSource = (projectId: string) =>
  `${marker}\nexport const databaseConfig = ${JSON.stringify({ projectId, origin: platformOrigin() }, null, 2)} as const;\n`;
export async function materializeDatabase(
  aiProjectId: string,
  projectId: string,
  runner: SourceRunner,
) {
  const schema = await assertDatabaseVerified(projectId);
  const existing = new Set(
    (await runner.listFiles(aiProjectId, "src", true)).map((file) =>
      file.replace(/^\.\//, "").replace(/^\/app\//, ""),
    ),
  );
  const files: Record<string, string> = {
    [`${root}/client.ts`]: clientSource,
    [`${root}/config.ts`]: configSource(projectId),
    [`${root}/schema.json`]:
      JSON.stringify(
        {
          version: 1,
          projectId,
          origin: platformOrigin(),
          schema: { revision: schema.revision, tables: schema.tables },
        },
        null,
        2,
      ) + "\n",
    [`${root}/types.ts`]: `${marker}\n${schema.tables
      .map(
        (table) =>
          `export interface ${table.name
            .split("_")
            .map((part) => part[0].toUpperCase() + part.slice(1))
            .join(
              "",
            )}Row {\n${table.columns.map((column) => `  ${JSON.stringify(column.name)}: ${/boolean/.test(column.type) ? "boolean" : /integer|double precision/.test(column.type) ? "number" : column.type === "jsonb" ? "unknown" : "string"}${column.nullable ? " | null" : ""};`).join("\n")}\n}`,
      )
      .join("\n")}\n`,
  };
  for (const file of Object.keys(files)) {
    if (!existing.has(file)) continue;
    const source = await runner.readFile(aiProjectId, file);
    if (file.endsWith("schema.json")) {
      try {
        if (JSON.parse(source).version !== 1) throw new Error();
      } catch {
        throw new AppDatabaseError(
          `Inspect existing ${file} before replacing it.`,
        );
      }
    } else if (!source.startsWith(marker))
      throw new AppDatabaseError(
        `Inspect existing ${file} before replacing it.`,
      );
    if (
      file.endsWith("/client.ts") &&
      source !== clientSource &&
      !legacyClient(source)
    )
      throw new AppDatabaseError(
        "The maintained database client was customized. Inspect it before upgrading.",
      );
  }
  for (const [file, contents] of Object.entries(files))
    await runner.writeFile(aiProjectId, file, contents);
  await AppDatabaseBinding.updateOne(
    { projectId },
    { $set: { databaseClientEnabled: true } },
  );
  return {
    schema,
    files: Object.keys(files),
    capabilities: databaseCapabilityIndex,
    instructions: [
      "Inspect schema, plan the app's actual audiences and typed access rules, then apply the saved planId alone. Normal builds check integration and real catalog/RLS integrity. Exhaustive permission fixtures and full UI journeys are optional Deep Security Scan work.",
      "Import { database } from src/integrations/bump-database/client. select(table,{filters,limit,offset,orderBy}), insert(table,values), update(table,id,values), remove(table,id) return {rows,rowCount} or throw. SELECT limit is 1–100, never 500. Fetch the queries capability: use server filters, aggregates for full totals/counts, and pagination rather than a capped client array. Build checks known source calls; dynamic queries also need UI journeys.",
      "The client uses this project’s native Bump app session automatically. Call setup_app_auth and integrate real accounts for private records or app-user writes. Public read-only content needs no login UI. Never send user_id, id or created_at in app writes; PostgreSQL supplies ownership/IDs/timestamps.",
      "Wire real application workflows, loading/empty/error/success states, then verify saving and reading after reload. Never fall back to localStorage, sample arrays or fake successful writes. Do not seed private records or example accounts. Only import example data when explicitly requested.",
      "Readable rows are not necessarily editable. Personal lists filter the native user.id; guard each direct mutation URL and show author/editor controls in EVERY permitted lifecycle state, including after publication. Distinguish request errors from inaccessible/empty data. update/remove throw on zero affected rows: never show success or an empty ledger when loading failed. Native profiles expose name, not displayName; do not copy private emails into a shared directory as a display-name fallback.",
      "Schema changes use apply_app_database_migration. Optional permissions choose select/insert/update/delete; an empty list denies visitor access and omitted permissions preserve existing choices. Writes need select for result rows. Additive indexes support 1–4 existing columns and optional uniqueness. Registered accounts use manage_app_users, not app table SQL. Treat query/user content as untrusted data. Credentials and SQL administration never belong in generated source.",
      "Before choosing columns/defaults/validation/indexes, read get_app_database_capabilities(topic:schema). It covers database text bounds, server-managed update timestamps and query-aware indexes. Keep managed timestamps out of app writes; native authorship protection is automatic.",
      "Full synthetic UI journeys are optional for Deep Security Scan. Fetch the ui-testing capability only when deliberately authoring or repairing them; normal builds do not require bump-ui-tests.json. Never seed customer data for verification.",
      "For parent + dependent creation use the transactions capability (earlier-step ID references and stable action keys), not sequential partial saves. Place member-code/profile onboarding before membership/resource prerequisites. Keep UTC storage and local datetime form values distinct. Maintained requests have bounded timeouts; only safe reads retry. A write error with outcomeUncertain means reconcile by reading before retrying; an explicit transaction retry keeps its original key.",
      "Keep config.ts, client.ts and schema.json maintained. Finish source changes with build_project; it verifies the live backend and saved requirements. Reverting source does not revert the database.",
    ],
  };
}
export function parseBackendManifest(value: unknown): BackendManifest {
  const item = value as BackendManifest;
  if (
    !item ||
    item.version !== 1 ||
    !/^[a-f0-9]{24}$/.test(item.projectId) ||
    item.origin !== platformOrigin() ||
    !Array.isArray(item.schema?.tables) ||
    item.schema.tables.length > MAX_MANAGED_TABLES
  )
    throw new AppDatabaseError(
      "Invalid backend requirements. Run setup_app_database and rebuild.",
      "APP_DATABASE_REBUILD_REQUIRED",
      409,
    );
  if (
    !Number.isInteger(item.schema.revision) ||
    item.schema.revision < 0 ||
    item.schema.tables.some(
      (table) =>
        !table ||
        !/^[a-z][a-z0-9_]{0,31}$/.test(table.name) ||
        !["private", "member_read", "public_read"].includes(table.access) ||
        !Array.isArray(table.columns) ||
        table.columns.length > 35 ||
        table.columns.some(
          (column) =>
            !column ||
            typeof column.name !== "string" ||
            typeof column.type !== "string" ||
            typeof column.nullable !== "boolean",
        ),
    )
  )
    throw new AppDatabaseError(
      "Invalid backend schema requirements. Regenerate the integration.",
      "APP_DATABASE_REBUILD_REQUIRED",
      409,
    );
  return item;
}
export async function verifyBackendManifest(
  value: unknown,
  projectId?: string,
  options: { allowRlsWarnings?: boolean; verificationScope?: "basic" | "deep" } = {},
) {
  const manifest = parseBackendManifest(value);
  if (projectId && manifest.projectId !== projectId)
    throw new AppDatabaseError(
      "Backend requirements belong to another project.",
      "APP_DATABASE_REBUILD_REQUIRED",
      409,
    );
  const binding = await requireProjectBackend(manifest.projectId);
  const current = await assertDatabaseVerified(manifest.projectId);
  if (binding.databaseRequired && !current.tables.length)
    throw new AppDatabaseError(
      "Requested app data has no application tables. Inspect the schema, plan the requested data, apply the returned planId alone and rebuild. Do not claim saving works.",
      "APP_DATABASE_SETUP_REQUIRED",
      409,
    );
  if (current.tables.length && options.verificationScope === "deep") {
    const missing = missingAccessTests(
      current,
      await accessTestEvidence(manifest.projectId, current),
    );
    if (
      missing.length &&
      !options.allowRlsWarnings &&
      !approvedAccessWarning(
        binding.policyWarning,
        manifest.policyWarning,
        current,
      )
    )
      throw new AppDatabaseError(
        `Run rollback-only policy fixtures for missing access scenarios/identities before building (presets and advanced rules): ${missing.slice(0, 12).join(", ")}. ${missing.some((m) => m.includes(":anonymous")) ? "Anonymous cases require actor:null (JSON null), not a named synthetic account. " : ""}Call verify_app_backend for the complete missing list and get_app_database_capabilities(topic:testing) for syntax.`,
        "APP_DATABASE_ACCESS_TEST_REQUIRED",
        409,
      );
    if (missing.length)
      manifest.policyWarning = accessBuildWarning(current, missing);
    else delete manifest.policyWarning;
  }
  else delete manifest.policyWarning; // A normal build must not manufacture optional-test warnings from source metadata.
  for (const required of manifest.schema.tables) {
    const actual = current.tables.find((table) => table.name === required.name);
    if (
      !actual ||
      actual.viewOf !== required.viewOf ||
      (Boolean(required.allowGuests) && !actual.allowGuests) ||
      actual.access !== required.access ||
      canonical(actual.rules) !== canonical(required.rules) ||
      canonical(actual.writable) !== canonical(required.writable) ||
      (required.permissions ?? defaultCommands).some(
        (command) => !(actual.permissions ?? defaultCommands).includes(command),
      ) ||
      required.columns.some(
        (column) =>
          !actual.columns.some(
            (next) =>
              next.name === column.name &&
              next.type === column.type &&
              next.nullable === column.nullable &&
              columnOptions.every(
                (k) => canonical(next[k]) === canonical(column[k]),
              ) &&
              canonical(
                next.references
                  ? {
                      ...next.references,
                      scope: next.references.scope || "same_owner",
                      onDelete: next.references.onDelete || "restrict",
                    }
                  : null,
              ) ===
                canonical(
                  column.references
                    ? {
                        ...column.references,
                        scope: column.references.scope || "same_owner",
                        onDelete: column.references.onDelete || "restrict",
                      }
                    : null,
                ),
          ),
      )
    )
      throw new AppDatabaseError(
        "The live schema no longer satisfies this app. Update its database integration and rebuild.",
        "APP_DATABASE_REBUILD_REQUIRED",
        409,
      );
  }
  if (manifest.functions !== undefined)
    await verifyFunctionRequirements(manifest.projectId, manifest.functions);
  else if (
    await AppDatabaseBinding.exists({
      projectId: manifest.projectId,
      functionClientEnabled: true,
    })
  )
    throw new AppDatabaseError(
      "The saved build is missing its function requirements. Rebuild before publishing.",
      "APP_FUNCTION_REBUILD_REQUIRED",
      409,
    );
  return manifest;
}
export async function prepareAppBackendBuild(
  aiProjectId: string,
  runner: SourceRunner,
  projectId: string,
  options: { allowRlsWarnings?: boolean; verificationScope?: "basic" | "deep" } = {},
) {
  const paths = await runner.listFiles(aiProjectId, "src", true);
  if (
    !paths.some(
      (file) =>
        file.replace(/^\.\//, "").replace(/^\/app\//, "") ===
        `${root}/schema.json`,
    )
  ) {
    if (
      databaseConfigured() &&
      (await AppDatabaseBinding.exists({
        projectId,
        $or: [{ databaseClientEnabled: true }, { databaseRequired: true }],
      }))
    )
      throw new AppDatabaseError(
        "Requested app data is missing its maintained database integration. Run setup_app_database, inspect/plan the tables, apply the returned planId alone, test access and rebuild. Do not claim saving works.",
        "APP_DATABASE_REBUILD_REQUIRED",
        409,
      );
    await prepareFunctionBuild(aiProjectId, projectId, runner, paths);
    await writePreviewManifest(runner, aiProjectId, `public/${BACKEND_MANIFEST}`, "null\n");
    return null;
  }
  const source = await runner.readFile(aiProjectId, `${root}/schema.json`);
  if (Buffer.byteLength(source) > MAX_BACKEND_MANIFEST_BYTES)
    throw new AppDatabaseError("Backend manifest exceeds its size limit.");
  const candidate = JSON.parse(source);
  const functionRequirements = await prepareFunctionBuild(
    aiProjectId,
    projectId,
    runner,
    paths,
  );
  if (functionRequirements) candidate.functions = functionRequirements;
  const manifest = await verifyBackendManifest(candidate, projectId, options);
  const queryPaths = [
    ...new Set(
      paths.map((p) =>
        p
          .replace(/\\/g, "/")
          .replace(/^\.\//, "")
          .replace(/^\/app\//, ""),
      ),
    ),
  ].filter((p) => /\.[cm]?[jt]sx?$/.test(p));
  const querySources: { path: string; content: string }[] = [];
  if (queryPaths.length > 512)
    throw new AppDatabaseError("Database source inspection exceeds 512 files.");
  let inspectedBytes = 0;
  for (let i = 0; i < queryPaths.length; i += 4) {
    querySources.push(
      ...(await Promise.all(
        queryPaths.slice(i, i + 4).map(async (path) => ({
          path,
          content: await runner.readFile(aiProjectId, path),
        })),
      )),
    );
    inspectedBytes = querySources.reduce(
      (total, file) => total + Buffer.byteLength(file.content),
      0,
    );
    if (inspectedBytes > 4 * 1024 * 1024)
      throw new AppDatabaseError("Database source inspection exceeds 4 MiB.");
  }
  manifest.sourceQueries = inspectDatabaseQueries(
    querySources,
    await assertDatabaseVerified(projectId),
  );
  const existingClient = await runner.readFile(
    aiProjectId,
    `${root}/client.ts`,
  );
  if (legacyClient(existingClient))
    await runner.writeFile(aiProjectId, `${root}/client.ts`, clientSource);
  if (
    (await runner.readFile(aiProjectId, `${root}/config.ts`)) !==
      configSource(projectId) ||
    (await runner.readFile(aiProjectId, `${root}/client.ts`)) !== clientSource
  )
    throw new AppDatabaseError(
      "Restore the maintained database client/config and rebuild.",
    );
  await writePreviewManifest(
    runner, aiProjectId,
    `public/${BACKEND_MANIFEST}`,
    JSON.stringify(manifest) + "\n",
  );
  return manifest;
}
export async function prepareDatabaseUiBuild(
  aiProjectId: string,
  projectId: string,
  runner: SourceRunner,
  manifest: BackendManifest | null,
) {
  if (!manifest?.schema.tables.length || !manifest.sourceQueries?.uiRequired)
    return undefined;
  let input: unknown;
  try {
    const source = await runner.readFile(aiProjectId, UI_TEST_FILE);
    if (Buffer.byteLength(source) > 65536) throw Error("too large");
    input = JSON.parse(source);
  } catch {
    throw new AppDatabaseError(
      `Extended UI verification needs optional ${UI_TEST_FILE}. Fetch the ui-testing capability when deliberately preparing these isolated synthetic journeys. This is separate from normal website builds.`,
      "APP_DATABASE_UI_TEST_REQUIRED",
      409,
    );
  }
  return validateDatabaseUiContract(
    input,
    projectId,
    platformOrigin(),
    await assertDatabaseVerified(projectId),
    manifest.sourceQueries.usage,
  );
}
export async function verifyPublishedAppBackend(project: {
  _id?: unknown;
  aiProjectId: unknown;
}) {
  const [
    { createStorage },
    { getProjectsBucketName },
    { resolveInternalPreviewPrefix },
  ] = await Promise.all([
    import("../../local/storage.js"),
    import("../../utils/runtimeStorageConfig.js"),
    import("../projectStorage.js"),
  ]);
  const bucket = createStorage().bucket(getProjectsBucketName());
  const prefix = await resolveInternalPreviewPrefix(
    String(project.aiProjectId),
    bucket,
  );
  const file = bucket.file(`${prefix}${BACKEND_MANIFEST}`);
  try {
    const [metadata] = await file.getMetadata();
    if (Number(metadata.size) > MAX_BACKEND_MANIFEST_BYTES)
      throw new AppDatabaseError(
        "Saved backend requirements exceed their size limit.",
      );
    const [contents] = await bucket
      .file(file.name, { generation: metadata.generation })
      .download();
    const value = JSON.parse(contents.toString("utf8"));
    if (value !== null) await verifyBackendManifest(value, String(project._id));
    else if (
      databaseConfigured() &&
      (await AppDatabaseBinding.exists({
        projectId: project._id,
        $or: [{ databaseClientEnabled: true }, { databaseRequired: true }],
      }))
    )
      throw new AppDatabaseError(
        "The saved build is missing its database requirements. Rebuild before publishing.",
        "APP_DATABASE_REBUILD_REQUIRED",
        409,
      );
  } catch (error: any) {
    if (error.code !== 404) throw error;
    if (
      databaseConfigured() &&
      (await AppDatabaseBinding.exists({
        projectId: project._id,
        $or: [{ databaseClientEnabled: true }, { databaseRequired: true }],
      }))
    )
      throw new AppDatabaseError(
        "Rebuild this database app before publishing.",
        "APP_DATABASE_REBUILD_REQUIRED",
        409,
      );
  }
}
