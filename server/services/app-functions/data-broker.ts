import { resendCommand } from '../resend/broker.js';
import { checkedMessage } from '../resend/provider.js';
import { AppAuthStorage } from "../../models/AppDatabase.mongoose.js";
import { createHash } from "node:crypto";
import { AppFunction, AppFunctionSlot } from "../../models/AppFunction.mongoose.js";
import { AppJob } from "../../models/AppJob.mongoose.js";
import { AppSupabaseFunctionReceipt } from "../../models/AppSupabaseFunctionReceipt.mongoose.js";
import { AppDatabaseError } from "../app-database/config.js";
import {
  runtimeQuery,
  runtimeTransaction,
  type RuntimeQuery,
  type RuntimeTransaction,
} from "../app-database/runtime.js";
import { requireFunctionBackend } from "./backend.js";
import { openSupabaseFunctionToken, supabaseAuthRequired } from "./supabase-session.js";
import { supabaseBroker } from "../supabase/SupabaseBrokerClient.js";
import { SupabaseError } from "../supabase/policy.js";
import type { FunctionArtifact } from "./registry.js";
import { AppUser } from "../app-auth/store.js";
import { appUserCanSignIn } from "../app-auth/accounts.js";
import {
  assertFunctionSecretGrant,
  assertNoFunctionSecretDisclosure,
  type SecretGrantRef,
} from "./secret-grants.js";
export type FunctionCaller =
  | {
      kind: "user";
      identity?: {
        id: string;
        credentialRevision?: number;
        kind?: "member" | "guest";
      };
    }
  | { kind: "test"; actor: string }
  | {
      kind: "job";
      jobId: string;
      jobRevision: number;
      manual: boolean;
      operationPrefix: string;
      authEpoch: number;
    };
export interface InvocationContext {
  projectId: string;
  name: string;
  version: string;
  invocationId: string;
  leaseOwner: string;
  authEpoch: number;
  caller: FunctionCaller;
  secretGrant?: SecretGrantRef;
  supabaseSession?: string;
}
export function assertFunctionDataScopes(
  scopes: FunctionArtifact["userScopes"],
  request: RuntimeQuery | RuntimeTransaction,
) {
  const steps =
    request?.action === "transaction"
      ? request.steps
      : [request as RuntimeQuery];
  if (
    !Array.isArray(steps) ||
    steps.length < 1 ||
    steps.length > 8 ||
    steps.some(
      (step) =>
        !step ||
        !scopes.some(
          (scope) =>
            scope.table === step.table && scope.actions.includes(step.action),
        ) ||
        (step.include !== undefined &&
          (!Array.isArray(step.include) ||
            step.include.some(
              (child) =>
                !child ||
                !scopes.some(
                  (scope) =>
                    scope.table === child.table &&
                    scope.actions.includes("select"),
                ),
            ))),
    )
  )
    throw new AppDatabaseError(
      "This function was not granted every requested table/action.",
      "APP_FUNCTION_SCOPE_DENIED",
      403,
    );
}
export async function assertInvocationAdmission(context: InvocationContext) {
  await assertFunctionSecretGrant(context);
  const binding = await requireFunctionBackend(context.projectId);
  if (binding.authEpoch !== context.authEpoch)
    throw new AppDatabaseError(
      "This invocation predates backend recovery.",
      "APP_FUNCTION_BACKEND_CHANGED",
      409,
    );
  const lease = binding.kind === "supabase"
    ? await AppFunctionSlot.exists({
      key: { $in: [`project:${context.projectId}:0`, `project:${context.projectId}:1`] },
      owner: context.leaseOwner, until: { $gt: new Date() },
    })
    : await AppAuthStorage.exists({
      projectId: context.projectId,
      migrating: false,
      leases: {
        $elemMatch: { id: context.leaseOwner, expiresAt: { $gt: new Date() } },
      },
    });
  if (!lease) throw new AppDatabaseError("The invocation backend lease expired.");
  if (
    !(await AppFunction.exists({
      projectId: context.projectId,
      name: context.name,
      status: "active",
    }))
  )
    throw new AppDatabaseError("This function was paused.");
  const caller = context.caller;
  if (binding.kind === "bump" && caller.kind === "user" && caller.identity) {
    const user = await AppUser.findOne({
      projectId: context.projectId,
      _id: caller.identity.id,
    });
    if (
      !(await appUserCanSignIn(user)) ||
      (user.credentialRevision || 0) !==
        (caller.identity.credentialRevision || 0)
    )
      throw new AppDatabaseError(
        "App account access was revoked.",
        "APP_FUNCTION_AUTH_REQUIRED",
        401,
      );
  }
  if (
    caller.kind === "job" &&
    !(await AppJob.exists({
      projectId: context.projectId,
      id: caller.jobId,
      revision: caller.jobRevision,
      ...(!caller.manual ? { enabled: true } : {}),
    }))
  )
    throw new AppDatabaseError(
      "This job was changed or disabled.",
      "APP_JOB_CHANGED_OR_DISABLED",
      409,
    );
  return binding;
}
export async function brokerFunctionData(
  context: InvocationContext,
  artifact: FunctionArtifact,
  query: unknown,
  operation: string,
) {
  const binding = await assertInvocationAdmission(context);
  await assertNoFunctionSecretDisclosure(context, query);
  if (query && typeof query === 'object' && 'action' in query && query.action === 'resend_send') {
    if (context.secretGrant) throw new AppDatabaseError('Use a separate Function without secret grants to send email.');
    const message = checkedMessage('message' in query ? query.message : undefined);
    const caller = context.caller;
    if (caller.kind === 'test') return { simulated: true, message: 'Validated the email. Test runs do not contact Resend.' };
    const identity = caller.kind === 'job' ? caller.jobId : caller.identity?.id;
    const prefix = caller.kind === 'job' ? caller.operationPrefix : context.invocationId;
    return resendCommand('send', { projectId: context.projectId, version: context.version, message,
      operation: JSON.stringify([context.authEpoch, context.name, context.version, caller.kind, identity, prefix, operation]) });
  }
  const request = query as RuntimeQuery | RuntimeTransaction,
    caller = context.caller,
    scopes =
      caller.kind === "user" ? artifact.userScopes : artifact.serviceScopes;
  assertFunctionDataScopes(scopes, request);
  if (binding.kind === "supabase") {
    if (Buffer.byteLength(JSON.stringify(request)) > 50_000) {
      throw new AppDatabaseError("Supabase Function data requests must be smaller than 50 KB.");
    }
    if (request.action === "transaction") {
      throw new AppDatabaseError("Supabase Functions support individual CRUD requests.");
    }
    if (caller.kind === "user" && !caller.identity && request.action !== "select") {
      throw supabaseAuthRequired();
    }
    const token = caller.kind === "user" ? openSupabaseFunctionToken(context) : undefined;
    if (caller.kind === "user" && caller.identity && !token) throw supabaseAuthRequired();
    const run = async () => {
      try {
        return await supabaseBroker("function-data", {
          ...binding.request, authEpoch: binding.authEpoch, service: caller.kind !== "user",
          token, query: request,
        });
      } catch (error) {
        if (error instanceof SupabaseError) throw new AppDatabaseError(error.message, error.code, error.statusCode);
        throw error;
      }
    };
    if (caller.kind !== "job" || request.action === "select") return run();
    // A scheduled retry must never replay a provider write whose outcome is
    // unknown. Successful operations can return their original result.
    const key = `${context.projectId}:${context.authEpoch}:${caller.operationPrefix}:${operation}`;
    const requestHash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
    await AppSupabaseFunctionReceipt.init();
    try {
      await AppSupabaseFunctionReceipt.create({
        key, requestHash, status: "reserved", expiresAt: new Date(Date.now() + 35 * 86400000),
      });
    } catch (error: any) {
      if (error.code !== 11000) throw error;
      const prior = await AppSupabaseFunctionReceipt.findOne({ key }).select("+result").lean();
      if (prior?.status === "done" && prior.requestHash === requestHash) return prior.result;
      throw new AppDatabaseError("The previous Supabase write could not be safely replayed.", "APP_FUNCTION_RPC_CONFLICT", 409);
    }
    const result = await run();
    await AppSupabaseFunctionReceipt.updateOne({ key, requestHash }, { $set: { status: "done", result } });
    return result;
  }
  const prefix =
    caller.kind === "job" ? caller.operationPrefix : context.invocationId;
  if (request.action === "transaction")
    return runtimeTransaction(
      context.projectId,
      request,
      caller.kind === "user" ? caller.identity : undefined,
      {
        scope: `${context.authEpoch}:${caller.kind === "user" ? caller.identity?.credentialRevision || 0 : context.version}`,
        ...(caller.kind === "user"
          ? {}
          : {
              service: {
                operationId: `function:${prefix}:${operation}`,
                actor: `function:${context.name}:${context.version}`,
              },
            }),
      },
    );
  if (caller.kind === "user")
    return runtimeQuery(context.projectId, request, caller.identity);
  return runtimeQuery(context.projectId, request, undefined, {
    operationId: `function:${prefix}:${operation}`,
    actor: `function:${context.name}:${context.version}`,
  });
}
