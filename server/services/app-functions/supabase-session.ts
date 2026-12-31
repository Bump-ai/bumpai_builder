import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { AppDatabaseError, databaseConfig } from "../app-database/config.js";
import type { InvocationContext } from "./data-broker.js";

export const supabaseAuthRequired = () =>
  new AppDatabaseError("Sign in to this app again.", "APP_FUNCTION_AUTH_REQUIRED", 401);

export const validSupabaseBearer = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 8192 &&
  /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value);

export async function verifySupabaseFunctionUser(
  backend: { url: string; publishableKey: string }, token: string,
) {
  if (!validSupabaseBearer(token)) throw supabaseAuthRequired();
  const unavailable = () => new AppDatabaseError("App sign-in could not be verified.", "APP_FUNCTION_AUTH_UNAVAILABLE", 503);
  const response = await fetch(`${backend.url}/auth/v1/user`, {
    headers: { apikey: backend.publishableKey, Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  }).catch(() => { throw unavailable(); });
  if (!response.ok) {
    await response.body?.cancel();
    if ([400, 401, 403].includes(response.status)) throw supabaseAuthRequired();
    throw unavailable();
  }
  const user = await response.json();
  if (typeof user?.id !== "string" || !/^[a-f0-9-]{36}$/i.test(user.id) ||
      Date.parse(user.banned_until ?? "") > Date.now()) throw supabaseAuthRequired();
  return { id: user.id as string, kind: user.is_anonymous === true ? "guest" as const : "member" as const };
}

function tokenCrypto(context: InvocationContext) {
  const aad = Buffer.from(JSON.stringify([
    databaseConfig().environment, context.projectId, context.name, context.version,
    context.invocationId, context.leaseOwner, context.authEpoch,
    context.caller.kind === "user" ? context.caller.identity?.id : null,
  ]));
  const key = Buffer.from(hkdfSync("sha256", process.env.BUMP_DATABASE_ROLE_SECRET!, aad,
    "bump-function-supabase-session-v1", 32));
  return { key, aad };
}

// The trusted broker needs the original token to retain Supabase RLS. Only
// ciphertext crosses the durable execution queue and it is bound to this call.
export function sealSupabaseFunctionToken(context: InvocationContext, token: string) {
  const { key, aad } = tokenCrypto(context);
  try {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad);
    return Buffer.concat([iv, cipher.update(token), cipher.final(), cipher.getAuthTag()]).toString("base64url");
  } finally {
    key.fill(0);
  }
}

export function openSupabaseFunctionToken(context: InvocationContext) {
  if (!context.supabaseSession) return undefined;
  const { key, aad } = tokenCrypto(context);
  try {
    const bytes = Buffer.from(context.supabaseSession, "base64url");
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(aad);
    cipher.setAuthTag(bytes.subarray(-16));
    const token = Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString();
    if (!validSupabaseBearer(token)) throw supabaseAuthRequired();
    return token;
  } catch {
    throw supabaseAuthRequired();
  } finally {
    key.fill(0);
  }
}
