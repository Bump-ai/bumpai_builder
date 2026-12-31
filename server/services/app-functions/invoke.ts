import { randomUUID, createHash } from "node:crypto";
import {
  AppFunction,
  AppFunctionInvocation,
  AppFunctionSlot,
  initializeFunctionModels,
} from "../../models/AppFunction.mongoose.js";
import {
  AppDatabaseError,
  databaseConfig,
  appIdentifier,
} from "../app-database/config.js";
import { requireFunctionBackend } from "./backend.js";
import { sealSupabaseFunctionToken, supabaseAuthRequired, verifySupabaseFunctionUser } from "./supabase-session.js";
import { loadFunctionArtifact } from "./registry.js";
import {
  executeLocalFunction,
  type FunctionExecution,
  type FunctionBroker,
} from "./local-executor.js";
import { isLocalMode } from "../../local/config.js";
import { AppAuthStorage } from "../../models/AppDatabase.mongoose.js";
import {
  brokerFunctionData,
  type FunctionCaller,
  type InvocationContext,
} from "./data-broker.js";
import { executeCloudFunction } from "./cloud-executor.js";
import { AppUser } from "../app-auth/store.js";
import { appUserCanSignIn } from "../app-auth/accounts.js";
import {
  functionSecretGrant,
  resolveFunctionSecrets,
  assertNoFunctionSecretDisclosure,
} from "./secret-grants.js";
import { assertInvocationAdmission } from "./data-broker.js";
type Caller = FunctionCaller;
async function reserveSlot(prefix: string, count: number, owner: string) {
  for (let index = 0; index < count; index++) {
    const key = `${prefix}:${index}`;
    try {
      const slot = await AppFunctionSlot.findOneAndUpdate(
        { key, until: { $lte: new Date() } },
        { $set: { owner, until: new Date(Date.now() + 90_000) } },
        { upsert: true, returnDocument: "after" },
      ).lean();
      if (slot) return key;
    } catch (error: any) {
      if (error.code !== 11000) throw error;
    }
  }
  throw new AppDatabaseError(
    "Function capacity is busy. Retry shortly.",
    "APP_FUNCTION_BUSY",
    503,
  );
}
export async function invokeFunction(
  projectId: string,
  name: string,
  input: unknown,
  id: string,
  caller: Caller,
  versionId?: string,
  supabaseToken?: string,
) {
  name = appIdentifier(name);
  if (
    !/^[a-f0-9-]{36}$/.test(id) ||
    Buffer.byteLength(JSON.stringify(input ?? null)) > 65536
  )
    throw new AppDatabaseError(
      "Provide an invocation UUID and at most 64 KB of input.",
    );
  const binding = await requireFunctionBackend(projectId);
  if (supabaseToken) {
    if (binding.kind !== "supabase" || caller.kind !== "user") throw supabaseAuthRequired();
    caller = { kind: "user", identity: await verifySupabaseFunctionUser(binding, supabaseToken) };
  } else if (binding.kind === "supabase" && caller.kind === "user" && caller.identity) {
    throw supabaseAuthRequired();
  }
  if (caller.kind === "job" && caller.authEpoch !== binding.authEpoch)
    throw new AppDatabaseError(
      "This job predates backend recovery.",
      "APP_FUNCTION_BACKEND_CHANGED",
      409,
    );
  await initializeFunctionModels();
  const fn = await AppFunction.findOne({
    projectId,
    name,
    status: "active",
  }).lean();
  if (!fn?.activeVersion)
    throw new AppDatabaseError(
      "This function is unavailable.",
      "APP_FUNCTION_UNAVAILABLE",
      409,
    );
  const version = versionId || fn.activeVersion,
    artifact = await loadFunctionArtifact(projectId, name, version);
  if (artifact.backendEpoch !== (binding.kind === "supabase" ? binding.authEpoch : undefined)) {
    throw new AppDatabaseError("Redeploy this function for the project's current backend.", "APP_FUNCTION_BACKEND_CHANGED", 409);
  }
  const secretGrant = await functionSecretGrant(projectId, name, version);
  if (binding.kind === "bump" && caller.kind === "user" && caller.identity) {
    const user = await AppUser.findOne({ projectId, _id: caller.identity.id });
    if (!(await appUserCanSignIn(user)))
      throw new AppDatabaseError(
        "Sign in again.",
        "APP_FUNCTION_AUTH_REQUIRED",
        401,
      );
    caller = {
      kind: "user",
      identity: {
        id: String(user._id),
        credentialRevision: user.credentialRevision || 0,
        kind: user.isAnonymous ? "guest" : "member",
      },
    };
  }
  if (
    caller.kind === "user" &&
    artifact.auth === "member" &&
    (!caller.identity || caller.identity.kind === "guest")
  )
    throw new AppDatabaseError(
      "Sign in before calling this function.",
      "APP_FUNCTION_AUTH_REQUIRED",
      401,
    );
  const callerKey =
    caller.kind === "user"
      ? `user:${caller.identity?.id || "public"}`
      : caller.kind === "test"
        ? `creator:${caller.actor}`
        : `job:${caller.jobId}`;
  const requestHash = createHash("sha256")
    .update(JSON.stringify(input ?? null))
    .digest("hex");
  const prior = await AppFunctionInvocation.findOne({
    projectId,
    name,
    id,
    caller: callerKey,
  })
    .select("+result +requestHash +secretGrant")
    .lean();
  if (prior) {
    if (
      JSON.stringify(prior.secretGrant ?? null) !==
      JSON.stringify(secretGrant ?? null)
    )
      throw new AppDatabaseError(
        "Secret access changed. Start a new invocation.",
        "APP_FUNCTION_SECRET_REVOKED",
        403,
      );
    await assertNoFunctionSecretDisclosure(
      { projectId, name, version: prior.version, secretGrant },
      prior.result,
    );
    if (prior.authEpoch !== binding.authEpoch)
      throw new AppDatabaseError(
        "This invocation predates backend recovery. Start a new operation.",
        "APP_FUNCTION_BACKEND_CHANGED",
        409,
      );
    if (prior.requestHash !== requestHash)
      throw new AppDatabaseError(
        "This invocation identity was used with different input.",
        "APP_FUNCTION_INVOCATION_EXISTS",
        409,
      );
    if (prior.status === "succeeded")
      return {
        id,
        value: prior.result,
        durationMs: prior.durationMs,
        replayed: true,
      };
    throw new AppDatabaseError(
      "This invocation already ran or is running. Inspect its history before repeating a write.",
      "APP_FUNCTION_INVOCATION_EXISTS",
      409,
    );
  }
  const owner = randomUUID(),
    slots: string[] = [];
  const started = performance.now();
  let leased = false;
  try {
    slots.push(
      await reserveSlot(
        `environment:${databaseConfig().environment}`,
        databaseConfig().environment === "prod" ? 8 : 2,
        owner,
      ),
    );
    slots.push(await reserveSlot(`project:${projectId}`, 2, owner));
    if (binding.kind === "bump") {
      const gate = await AppAuthStorage.findOneAndUpdate(
      { projectId, storage: "postgres", migrating: false },
      {
        $push: {
          leases: { id: owner, expiresAt: new Date(Date.now() + 90_000) },
        },
      },
      { returnDocument: "after" },
    ).lean();
    if (!gate)
      throw new AppDatabaseError(
        "The backend is being recovered or migrated. Retry shortly.",
        "APP_FUNCTION_BACKEND_BUSY",
        503,
      );
      leased = true;
    }
    const admittedBinding = await requireFunctionBackend(projectId);
    if (admittedBinding.authEpoch !== binding.authEpoch)
      throw new AppDatabaseError(
        "The backend was recovered. Start a new operation.",
        "APP_FUNCTION_BACKEND_CHANGED",
        409,
      );
    try {
      await AppFunctionInvocation.create({
        environment: databaseConfig().environment,
        authEpoch: binding.authEpoch,
        projectId,
        name,
        id,
        version,
        requestHash,
        caller: callerKey,
        kind: caller.kind,
        status: "running",
        secretGrant,
        expiresAt: new Date(Date.now() + 7 * 86400000),
      });
    } catch (error: any) {
      if (error.code === 11000)
        throw new AppDatabaseError(
          "Invocation identity already exists. Inspect history before retrying.",
          "APP_FUNCTION_INVOCATION_EXISTS",
          409,
        );
      throw error;
    }
    let admitted = true;
    const context: InvocationContext = {
      projectId,
      name,
      version,
      invocationId: id,
      leaseOwner: owner,
      authEpoch: binding.authEpoch,
      caller,
      secretGrant,
    };
    if (supabaseToken) context.supabaseSession = sealSupabaseFunctionToken(context, supabaseToken);
    const broker: FunctionBroker = async (query, operation) => {
      if (!admitted) throw new AppDatabaseError("The invocation has ended.");
      return brokerFunctionData(context, artifact, query, operation);
    };
    let execution: FunctionExecution;
    try {
      execution = isLocalMode()
        ? await executeLocalFunction(
            artifact.source,
            input,
            caller.kind === "user" ? caller.identity || null : null,
            broker,
            undefined,
            15_000,
            await resolveFunctionSecrets(context),
          )
        : await executeCloudFunction(context, input);
    } finally {
      admitted = false;
    }
    await assertInvocationAdmission(context);
    await assertNoFunctionSecretDisclosure(context, execution.value);
    await AppFunctionInvocation.updateOne(
      { projectId, name, id, status: "running" },
      {
        $set: {
          status: "succeeded",
          durationMs: execution.durationMs,
          logs: secretGrant ? [] : execution.logs,
          result: execution.value,
        },
      },
    );
    return {
      id,
      value: execution.value,
      durationMs: execution.durationMs,
      replayed: false,
    };
  } catch (error) {
    if (!(
      error instanceof AppDatabaseError &&
      ["APP_FUNCTION_INVOCATION_EXISTS", "APP_FUNCTION_BUSY"].includes(
        error.code,
      )
    ))
      await AppFunctionInvocation.updateOne(
        { projectId, name, id, status: "running" },
        {
          $set: {
            status:
              error instanceof AppDatabaseError &&
              error.code === "APP_FUNCTION_TIMEOUT"
                ? "timed_out"
                : "failed",
            durationMs: Math.round(performance.now() - started),
            errorCode:
              error instanceof AppDatabaseError
                ? error.code
                : "APP_FUNCTION_FAILED",
          },
        },
      );
    throw error;
  } finally {
    if (leased)
      await AppAuthStorage.updateOne(
        { projectId },
        { $pull: { leases: { id: owner } } },
      );
    if (slots.length)
      await AppFunctionSlot.updateMany(
        { key: { $in: slots }, owner },
        { $set: { until: new Date(0) } },
      );
  }
}
