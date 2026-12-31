import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import {
  AppFunction,
  AppFunctionVersion,
  AppFunctionInvocation,
  initializeFunctionModels,
} from "../../models/AppFunction.mongoose.js";
import { AppDatabaseError, appIdentifier } from "../app-database/config.js";
import { assertDatabaseVerified } from "../app-database/schema.js";
import { requireFunctionBackend } from "./backend.js";
import { supabaseBroker } from "../supabase/SupabaseBrokerClient.js";
import type { SupabaseDataSchema } from "../../../src/types/supabase-data.js";
import { createStorage } from "../../local/storage.js";
import { getProjectsBucketName } from "../../utils/runtimeStorageConfig.js";
import {platformOrigin} from '../app-auth/policy.js';
export interface FunctionScope {
  table: string;
  actions: Array<"select" | "insert" | "update" | "delete">;
}
export interface FunctionArtifact {
  source: string;
  auth: "member" | "public";
  userScopes: FunctionScope[];
  serviceScopes: FunctionScope[];
  backendEpoch?: number;
}
function parseScopes(input: unknown): FunctionScope[] {
  if (!Array.isArray(input) || input.length > 16)
    throw new AppDatabaseError("Provide up to 16 explicit table scopes.");
  const tables = new Set<string>();
  return input.map((scope) => {
    if (
      !scope ||
      typeof scope !== "object" ||
      Object.keys(scope).some((key) => !["table", "actions"].includes(key))
    )
      throw new AppDatabaseError(
        "Each scope names a table and allowed actions.",
      );
    const table = appIdentifier(scope.table);
    if (
      tables.has(table) ||
      !Array.isArray(scope.actions) ||
      !scope.actions.length ||
      scope.actions.length > 4 ||
      new Set(scope.actions).size !== scope.actions.length ||
      scope.actions.some(
        (action: string) =>
          !["select", "insert", "update", "delete"].includes(action),
      )
    )
      throw new AppDatabaseError(
        "Choose distinct tables and explicit CRUD actions.",
      );
    tables.add(table);
    return { table, actions: [...scope.actions] };
  });
}
async function syntaxCheck(source: string) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["--check", "--input-type=module"], {
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new AppDatabaseError("Function syntax validation timed out."));
    }, 3000);
    child.on("error", () => {
      clearTimeout(timer);
      reject(
        new AppDatabaseError("Function syntax validation could not start."),
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      code === 0
        ? resolve()
        : reject(
            new AppDatabaseError("The function has invalid JavaScript syntax."),
          );
    });
    child.stdin.on("error", () => {});
    child.stdin.end(source);
  });
}
export async function deployFunction(
  projectId: string,
  input: any,
  actor: string,
) {
  const backend = await requireFunctionBackend(projectId);
  await initializeFunctionModels();
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input).some(
      (key) =>
        ![
          "name",
          "source",
          "sourcePath",
          "auth",
          "userScopes",
          "serviceScopes",
          "expectedRevision",
        ].includes(key),
    )
  )
    throw new AppDatabaseError(
      "Provide a function name, module source, auth, scopes and current revision.",
    );
  const name = appIdentifier(input.name);
  if (
    typeof input.source !== "string" ||
    !input.source.trim() ||
    Buffer.byteLength(input.source) > 32768 ||
    !Number.isInteger(input.expectedRevision) ||
    input.expectedRevision < 0 ||
    !["member", "public"].includes(input.auth)
  )
    throw new AppDatabaseError(
      "Provide at most 32 KB of JavaScript, member/public authentication and a valid revision.",
    );
  const userScopes = parseScopes(input.userScopes ?? []);
  const serviceScopes = parseScopes(input.serviceScopes ?? []);
  const scopes = [...userScopes, ...serviceScopes];
  const tables = backend.kind === "supabase"
    ? scopes.length
      ? (await supabaseBroker<SupabaseDataSchema>("data-schema", { ...backend.request, userId: actor }))
          .tables.filter(table => table.policyStatus === "verified").map(table => ({ name: table.name, viewOf: undefined }))
      : []
    : (await assertDatabaseVerified(projectId)).tables;
  for (const scope of scopes) {
    const table = tables.find((table) => table.name === scope.table);
    if (
      !table ||
      (table.viewOf && scope.actions.some((action) => action !== "select"))
    )
      throw new AppDatabaseError(
        "Scopes must name existing tables; views allow select only.",
      );
  }
  if (
    input.sourcePath !== undefined &&
    (typeof input.sourcePath !== "string" ||
      input.sourcePath.length > 200 ||
      !/^bump\/functions\/[a-z][a-z0-9_]{0,31}\.mjs$/.test(input.sourcePath))
  )
    throw new AppDatabaseError(
      "Function source belongs in bump/functions/name.mjs.",
    );
  await syntaxCheck(input.source);
  if (!(await AppFunction.exists({ projectId, name })))
    for (let slot = 0; slot < 20; slot++) {
      try {
        await AppFunction.create({
          projectId,
          name,
          slot,
          revision: 0,
          status: "paused",
        });
        break;
      } catch (error: any) {
        if (error.code !== 11000) throw error;
        if (await AppFunction.exists({ projectId, name })) break;
      }
    }
  const current = await AppFunction.findOne({ projectId, name }).lean();
  if (!current)
    throw new AppDatabaseError(
      "This project has reached its quota of 20 functions.",
      "APP_FUNCTION_QUOTA",
      409,
    );
  if (current.revision !== input.expectedRevision)
    throw new AppDatabaseError(
      "Function changed. Refresh its current revision.",
      "APP_FUNCTION_REVISION_CHANGED",
      409,
    );
  const artifact: FunctionArtifact = {
      source: input.source,
      auth: input.auth,
      userScopes,
      serviceScopes,
      ...(backend.kind === "supabase" ? { backendEpoch: backend.authEpoch } : {}),
    },
    bytes = Buffer.from(JSON.stringify(artifact));
  const id = randomUUID(),
    hash = createHash("sha256").update(bytes).digest("hex"),
    object = `app-functions/${projectId}/${name}/${id}.json`;
  await createStorage()
    .bucket(getProjectsBucketName())
    .file(object)
    .save(bytes, {
      resumable: false,
      contentType: "application/json",
      metadata: {
        cacheControl: "private, no-store",
        metadata: { sha256: hash, projectId },
      },
      preconditionOpts: { ifGenerationMatch: 0 },
    });
  await AppFunctionVersion.create({
    projectId,
    name,
    id,
    hash,
    object,
    sourcePath: input.sourcePath,
    auth: input.auth,
    userScopes,
    serviceScopes,
    ...(backend.kind === "supabase" ? { backendEpoch: backend.authEpoch } : {}),
    actor,
  });
  const changed = await AppFunction.findOneAndUpdate(
    { projectId, name, revision: input.expectedRevision },
    { $set: { activeVersion: id, status: "active" }, $inc: { revision: 1 } },
    { returnDocument: "after" },
  ).lean();
  if (!changed)
    throw new AppDatabaseError(
      "Function changed during deployment. Its previous active version was preserved.",
      "APP_FUNCTION_REVISION_CHANGED",
      409,
    );
  return {
    name,
    revision: changed.revision,
    version: id,
    hash,
    status: changed.status,
    instructions: [
      "Export default async (input, context) => JSON-compatible data. context.identity is the trusted app member or null; context.data(query) uses explicitly granted tables/actions and app-user RLS. context.log is bounded and redacted.",
      "The disposable sandbox has no platform credentials or network access. Use declared broker capabilities; arbitrary outbound networking and package installation are unavailable. Never put secrets in source.",
      "context.secrets contains only values the project owner explicitly granted to this immutable version in Data > Manage > Secrets after reviewing its source. Default access is empty. The agent cannot read values or create grants. New versions, replaced values and revoked grants require owner review; secret-bearing executions suppress logs and block literal secret values in results/data calls. Never copy or transform secrets into outputs, records or logs.",
      "Function deployment is independent of Vite/editor presence. Test behavior using a real account, then build_project to verify the maintained invocation integration.",
    ],
  };
}
export async function loadFunctionArtifact(
  projectId: string,
  name: string,
  id: string,
): Promise<FunctionArtifact> {
  name = appIdentifier(name);
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id))
    throw new AppDatabaseError("Choose an exact function version UUID.");
  const version = await AppFunctionVersion.findOne({ projectId, name, id })
    .select("+object")
    .lean();
  if (
    !version ||
    version.object !== `app-functions/${projectId}/${name}/${id}.json`
  )
    throw new AppDatabaseError(
      "Function version not found.",
      "APP_FUNCTION_NOT_FOUND",
      404,
    );
  const file = createStorage()
      .bucket(getProjectsBucketName())
      .file(version.object),
    [metadata] = await file.getMetadata();
  if (Number(metadata.size) > 65536)
    throw new AppDatabaseError("Function artifact exceeds its limit.");
  const [bytes] = await createStorage()
    .bucket(getProjectsBucketName())
    .file(version.object, { generation: metadata.generation })
    .download();
  if (
    bytes.length > 65536 ||
    createHash("sha256").update(bytes).digest("hex") !== version.hash
  )
    throw new AppDatabaseError("Function artifact checksum mismatch.");
  const artifact = JSON.parse(bytes.toString("utf8"));
  if (
    typeof artifact.source !== "string" ||
    !["member", "public"].includes(artifact.auth)
  )
    throw new AppDatabaseError("Invalid function artifact.");
  return {
    ...artifact,
    userScopes: parseScopes(artifact.userScopes),
    serviceScopes: parseScopes(artifact.serviceScopes),
  };
}
export async function setFunctionState(
  projectId: string,
  name: string,
  input: any,
) {
  name = appIdentifier(name);
  if (
    !input ||
    Object.keys(input).some(
      (key) => !["status", "version", "expectedRevision"].includes(key),
    ) ||
    !Number.isInteger(input.expectedRevision) ||
    (input.status !== undefined &&
      !["active", "paused"].includes(input.status)) ||
    (input.status === undefined && input.version === undefined)
  )
    throw new AppDatabaseError(
      "Choose active/paused or an existing version, with the current revision.",
    );
  if (input.version !== undefined)
    await loadFunctionArtifact(projectId, name, input.version);
  const changed = await AppFunction.findOneAndUpdate(
    { projectId, name, revision: input.expectedRevision },
    {
      $set: {
        ...(input.status ? { status: input.status } : {}),
        ...(input.version ? { activeVersion: input.version } : {}),
      },
      $inc: { revision: 1 },
    },
    { returnDocument: "after" },
  ).lean();
  if (!changed)
    throw new AppDatabaseError(
      "Function changed. Refresh before retrying.",
      "APP_FUNCTION_REVISION_CHANGED",
      409,
    );
  return {
    name: changed.name,
    status: changed.status,
    revision: changed.revision,
    activeVersion: changed.activeVersion,
  };
}
export async function listFunctions(projectId: string) {
  const since = new Date(Date.now() - 7 * 86400000),
    functions = await AppFunction.find({ projectId }).sort({ name: 1 }).lean();
  const stats = await AppFunctionInvocation.aggregate([
    { $match: { projectId, createdAt: { $gte: since } } },
    {
      $group: {
        _id: "$name",
        count: { $sum: 1 },
        succeeded: {
          $sum: { $cond: [{ $eq: ["$status", "succeeded"] }, 1, 0] },
        },
        completed: {
          $sum: {
            $cond: [
              { $in: ["$status", ["succeeded", "failed", "timed_out"]] },
              1,
              0,
            ],
          },
        },
      },
    },
  ]);
  return functions.map((fn) => {
    const stat = stats.find((stat) => stat._id === fn.name);
    return {
      name: fn.name,
      status: fn.status,
      revision: fn.revision,
      activeVersion: fn.activeVersion,
      endpoint:`${platformOrigin()}/api/app-functions/${projectId}/${fn.name}`,
      updatedAt: fn.updatedAt,
      invocations: stat?.count || 0,
      successRate: stat?.completed
        ? Math.round((stat.succeeded / stat.completed) * 1000) / 10
        : null,
    };
  });
}
export async function functionDetails(
  projectId: string,
  name: string,
  range: { from?: unknown; to?: unknown } = {},
) {
  const fn = (await listFunctions(projectId)).find((fn) => fn.name === name);
  if (!fn)
    throw new AppDatabaseError(
      "Function not found.",
      "APP_FUNCTION_NOT_FOUND",
      404,
    );
  const to =
    range.to === undefined
      ? new Date()
      : typeof range.to === "string" && range.to.length <= 40
        ? new Date(range.to)
        : new Date(NaN);
  const from =
    range.from === undefined
      ? new Date(to.getTime() - 7 * 86400000)
      : typeof range.from === "string" && range.from.length <= 40
        ? new Date(range.from)
        : new Date(NaN);
  if (
    !Number.isFinite(from.getTime()) ||
    !Number.isFinite(to.getTime()) ||
    from >= to ||
    to.getTime() > Date.now() + 60_000 ||
    to.getTime() - from.getTime() > 7 * 86400000 + 1000 ||
    from.getTime() < Date.now() - 7 * 86400000 - 60_000
  )
    throw new AppDatabaseError(
      "Choose a valid interval within the seven-day invocation retention window.",
    );
  const match = { projectId, name, createdAt: { $gte: from, $lte: to } };
  const versions = await AppFunctionVersion.find({ projectId, name })
    .select("id hash auth userScopes serviceScopes sourcePath createdAt -_id")
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();
  const invocations = await AppFunctionInvocation.find(match)
    .select("id version status kind durationMs errorCode logs createdAt -_id")
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
  const errorCount = {
    $sum: { $cond: [{ $in: ["$status", ["failed", "timed_out"]] }, 1, 0] },
  };
  const aggregates = await AppFunctionInvocation.aggregate([
    { $match: match },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              succeeded: {
                $sum: { $cond: [{ $eq: ["$status", "succeeded"] }, 1, 0] },
              },
              errors: errorCount,
              averageMs: { $avg: "$durationMs" },
            },
          },
        ],
        series: [
          {
            $group: {
              _id: {
                $dateToString: {
                  date: "$createdAt",
                  format: "%Y-%m-%dT%H:00:00Z",
                  timezone: "UTC",
                },
              },
              count: { $sum: 1 },
              errors: errorCount,
            },
          },
        ],
      },
    },
  ]);
  const totals = aggregates[0]?.totals[0] || {
      count: 0,
      succeeded: 0,
      errors: 0,
      averageMs: null,
    },
    completed = totals.succeeded + totals.errors;
  const start = Math.floor(from.getTime() / 3600000) * 3600000,
    series = Array.from(
      { length: Math.floor((to.getTime() - start) / 3600000) + 1 },
      (_, index) => {
        const at = new Date(start + index * 3600000).toISOString();
        const bucket = aggregates[0]?.series.find(
          (entry: any) => new Date(entry._id).toISOString() === at,
        );
        return { at, count: bucket?.count || 0, errors: bucket?.errors || 0 };
      },
    );
  return {
    ...fn,
    versions,
    invocations,
    range: { from: from.toISOString(), to: to.toISOString() },
    metrics: {
      count: totals.count,
      errors: totals.errors,
      averageMs: totals.averageMs,
      successRate: completed
        ? Math.round((totals.succeeded / completed) * 1000) / 10
        : null,
      series,
    },
  };
}
