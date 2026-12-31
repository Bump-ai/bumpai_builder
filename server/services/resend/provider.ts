import { createUnderPolicy, requireCreation } from "../connectorAdministration.js";
import { createHash, randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { AppFunction } from "../../models/AppFunction.mongoose.js";
import { ResendAccount, ResendLink, ResendOAuthState } from "../../models/Resend.mongoose.js";
import { credentialAad, EnvelopeEncryptionService } from "../credentials/EnvelopeEncryptionService.js";
import { AppDatabaseError } from "../app-database/config.js";
import { reserveEmail } from "../app-auth/email.js";
import { recordResendActivity } from "./activity.js";
import { connectionDetails, denied, invalid, requireMember, visible } from "./connections.js";

const endpoint = "https://api.resend.com";
const hash = (s: string) => createHash("sha256").update(s).digest("base64url");
const aad = (id: unknown, owner: string) =>
  credentialAad({
    credentialId: String(id),
    userId: owner,
    provider: "resend",
    environment: process.env.BUMPAI_ENVIRONMENT || "local",
  });
export const callbackPath = "/api/integrations/resend/callback";
export const clientPath = "/api/integrations/resend/client.json";
type Credential = { access: string; refresh?: string; clientId?: string };

async function token(parameters: Record<string, string>) {
  const response = await fetch(endpoint + "/oauth/token", {
    method: "POST",
    body: new URLSearchParams(parameters),
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw invalid("Resend authorization failed. Reconnect your account.");
  const result = await response.json();
  if (!result.access_token || !result.refresh_token || !(Number(result.expires_in) > 0))
    throw invalid("Resend returned an incomplete authorization.");
  const granted = String(result.scope || "").split(" ");
  const scope = granted.includes("full_access")
    ? "full_access"
    : granted.includes("emails:send")
      ? "emails:send"
      : undefined;
  return {
    scope,
    value: {
      access: String(result.access_token),
      refresh: String(result.refresh_token),
      clientId: parameters.client_id,
    },
    expiresAt: new Date(Date.now() + Number(result.expires_in) * 1000),
  };
}
export async function verifyResendKey(key: string) {
  if (!/^re_[A-Za-z0-9_-]{12,200}$/.test(key)) throw invalid("Enter a valid Resend API key.");
  const response = await fetch(endpoint + "/domains?limit=1", {
    headers: { Authorization: "Bearer " + key },
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (response.ok) return "full_access";
  if (response.status === 401 && (await response.json()).name === "restricted_api_key") return "emails:send";
  if (response.status === 429 || response.status >= 500)
    throw new AppDatabaseError(
      "Resend is temporarily unavailable. Try again shortly.",
      "RESEND_UNAVAILABLE",
      503,
    );
  throw invalid("Resend rejected the API key. Check that it is active.");
}
export async function startConnection(
  workspaceId: string,
  userId: string,
  input: Record<string, unknown>,
  origin: string,
  projectId?: string,
) {
  await requireCreation(workspaceId, userId, 'resend');
  const details = await connectionDetails(workspaceId, userId, input);
  if (input.method === "key" && typeof input.key === "string") {
    const key = input.key.trim();
    const started = Date.now();
    const scope = await verifyResendKey(key);
    const id = new mongoose.Types.ObjectId();
    const credential = await new EnvelopeEncryptionService().encrypt(
      JSON.stringify({ access: key }),
      aad(id, userId),
    );
    await createUnderPolicy(workspaceId, userId, "resend", session => ResendAccount.create([{ ...details, _id: id, method: "key", scope, credential }], { session }));
    if (projectId) await recordResendActivity(projectId, String(id), "Setup", "Verify credential", "Succeeded", started);
    return { id: String(id) };
  }
  if (input.method !== "oauth" || !["full_access", "emails:send"].includes(String(input.scope)))
    throw invalid("Choose an authentication method and scope.");
  const redirectUri = origin + callbackPath;
  const clientId = process.env.RESEND_OAUTH_CLIENT_ID || origin + clientPath;
  if (!process.env.RESEND_OAUTH_CLIENT_ID && !origin.startsWith("https://"))
    throw invalid(
      "OAuth needs a registered client for this local origin. Use your own API key or configure RESEND_OAUTH_CLIENT_ID.",
    );
  const state = randomBytes(32).toString("base64url"),
    verifier = randomBytes(48).toString("base64url");
  await ResendOAuthState.create({
    ...details,
    _id: hash(state),
    userId,
    verifier,
    scope: String(input.scope),
    redirectUri,
    clientId,
    expiresAt: new Date(Date.now() + 600000),
  });
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: String(input.scope),
    state,
    code_challenge: hash(verifier),
    code_challenge_method: "S256",
  });
  return { url: endpoint + "/oauth/authorize?" + params };
}
export async function replaceKey(workspaceId: string, userId: string, id: string, key: unknown) {
  await requireMember(workspaceId, userId);
  if (
    typeof key !== "string" ||
    !(await ResendAccount.exists({ _id: id, workspaceId, ownerId: userId, method: "key" }))
  )
    throw denied();
  const scope = await verifyResendKey(key.trim());
  const credential = await new EnvelopeEncryptionService().encrypt(
    JSON.stringify({ access: key.trim() }),
    aad(id, userId),
  );
  const row = await ResendAccount.updateOne(
    { _id: id, workspaceId, ownerId: userId, method: "key" },
    { $set: { credential, scope, reconnect: false } },
  );
  if (!row.matchedCount) throw denied();
  return { id };
}
export async function finishConnection(state: string, code: string) {
  if (!/^[\w-]{43}$/.test(state) || !code || code.length > 4096)
    throw invalid("The Resend authorization expired or was canceled.");
  const row = await ResendOAuthState.findOneAndDelete({ _id: hash(state), expiresAt: { $gt: new Date() } })
    .select("+verifier")
    .lean();
  if (!row?.userId || !row.workspaceId || !row.clientId || !row.redirectUri || !row.name || !row.scope)
    throw denied();
  await requireMember(row.workspaceId, row.userId);
  const result = await token({
    client_id: row.clientId,
    redirect_uri: row.redirectUri,
    grant_type: "authorization_code",
    code_verifier: row.verifier,
    code,
  });
  const id = new mongoose.Types.ObjectId();
  const credential = await new EnvelopeEncryptionService().encrypt(
    JSON.stringify(result.value),
    aad(id, row.userId),
  );
  const { workspaceId, userId, name, scope } = row;
  await createUnderPolicy(workspaceId, userId, "resend", session => ResendAccount.create([{
    _id: id,
    workspaceId,
    ownerId: userId,
    name,
    scope: result.scope || scope,
    method: "oauth",
    sharedWith: row.sharedWith,
    shareWorkspace: !!row.shareWorkspace,
    credential,
    expiresAt: result.expiresAt,
  }], { session }));
  return { id: String(id) };
}
async function projectToken(projectId: string, userId?: string, version?: string, expectedId?: string) {
  const link = await ResendLink.findById(projectId).lean();
  if (!link || (expectedId && expectedId !== link.accountId)) throw denied();
  if (
    version !== undefined &&
    !(await AppFunction.exists({ projectId, activeVersion: version, status: "active" }))
  )
    throw denied();
  await requireMember(link.workspaceId, link.linkedBy);
  const filter = {
    _id: link.accountId,
    ...visible(link.workspaceId, link.linkedBy),
    reconnect: { $ne: true },
  };
  if (userId) {
    await requireMember(link.workspaceId, userId);
    if (!(await ResendAccount.exists({ _id: link.accountId, ...visible(link.workspaceId, userId) })))
      throw denied();
  }
  const row = await ResendAccount.findOne(filter).select("+credential").lean();
  if (!row) throw denied();
  const encryption = new EnvelopeEncryptionService(),
    context = aad(row._id, row.ownerId);
  const value: Credential = JSON.parse(await encryption.decrypt(row.credential, context));
  const accountId = link.accountId;
  if (row.method === "key" || (row.expiresAt && +row.expiresAt > Date.now() + 30000)) return { key: value.access, accountId };
  const locked = await ResendAccount.updateOne(
    {
      ...filter,
      expiresAt: row.expiresAt,
      $and: [{ $or: [{ refreshingUntil: null }, { refreshingUntil: { $lt: new Date() } }] }],
    },
    { $set: { refreshingUntil: new Date(Date.now() + 60000) } },
  );
  if (!locked.modifiedCount) throw invalid("The Resend authorization is refreshing. Retry shortly.");
  try {
    const result = await token({
      client_id: value.clientId!,
      refresh_token: value.refresh!,
      grant_type: "refresh_token",
    });
    const credential = await encryption.encrypt(JSON.stringify(result.value), context);
    const saved = await ResendAccount.updateOne(
      { ...filter, expiresAt: row.expiresAt },
      {
        $set: { credential, scope: result.scope || row.scope, expiresAt: result.expiresAt },
        $unset: { refreshingUntil: 1 },
      },
    );
    if (!saved.modifiedCount) throw denied();
    return { key: result.value.access, accountId };
  } catch (reason) {
    await ResendAccount.updateOne(
      { _id: row._id, expiresAt: row.expiresAt },
      { $set: { reconnect: true }, $unset: { refreshingUntil: 1 } },
    );
    throw reason;
  }
}
export async function listDomains(projectId: string, userId: string) {
  const { key, accountId } = await projectToken(projectId, userId);
  return recordedRequest(projectId, accountId, "Chat", "GET /domains", async () => {
    const response = await fetch(endpoint + "/domains", {
      headers: { Authorization: "Bearer " + key },
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw invalid("Resend could not list domains. This operation requires Full access.");
    const { data } = await response.json();
    return {
      domains: data.map((item: { name: string; status: string }) => ({ name: item.name, status: item.status })),
    };
  });
}

async function recordedRequest<T>(projectId: string, accountId: string, source: "App" | "Chat", operation: string, request: () => Promise<T>) {
  const started = Date.now();
  try {
    const result = await request();
    await recordResendActivity(projectId, accountId, source, operation, "Succeeded", started);
    return result;
  } catch (error) {
    await recordResendActivity(projectId, accountId, source, operation, "Failed", started);
    throw error;
  }
}
export interface ResendMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
}
export function checkedMessage(value: unknown): ResendMessage {
  const m = value as Partial<ResendMessage> | null;
  const address = (email: unknown) =>
    typeof email === "string" && email.length <= 254 && /^[^\s<>,;@]+@[^\s<>,;@]+\.[^\s<>,;@]+$/.test(email);
  if (
    !m ||
    !address(m.from) ||
    !address(m.to) ||
    typeof m.subject !== "string" ||
    !m.subject.trim() ||
    m.subject.length > 256 ||
    /[\r\n]/.test(m.subject) ||
    typeof m.text !== "string" ||
    !m.text.trim() ||
    m.text.length > 32000 ||
    (m.html !== undefined && (typeof m.html !== "string" || m.html.length > 64000))
  )
    throw invalid("Provide one sender, one recipient, a subject and a text body.");
  const body = {
    from: m.from!,
    to: m.to!,
    subject: m.subject,
    text: m.text,
    ...(m.html ? { html: m.html } : {}),
  };
  if (Buffer.byteLength(JSON.stringify(body)) > 48000) throw invalid("The email must fit within 48 KB.");
  return body;
}
export async function sendMessage(projectId: string, message: unknown, operation: string, version: string) {
  const body = checkedMessage(message);
  if (typeof version !== "string" || !version) throw denied();
  const { key, accountId } = await projectToken(projectId, undefined, version);
  await reserveEmail("resend-project:" + projectId, 200);
  await reserveEmail("resend-recipient:" + projectId + ":" + hash(body.to.toLowerCase()), 20);
  return recordedRequest(projectId, accountId, "App", "POST /emails", () => postEmail(key, body, projectId + "/" + operation));
}
export async function sendApprovedEmail(
  projectId: string,
  userId: string,
  accountId: string,
  message: unknown,
  approvalId: string,
) {
  const { key } = await projectToken(projectId, userId, undefined, accountId);
  const body = checkedMessage(message);
  return recordedRequest(projectId, accountId, "Chat", "POST /emails", () => postEmail(key, body, "chat/" + approvalId));
}
async function postEmail(key: string, body: ResendMessage, identity: string) {
  const response = await fetch(endpoint + "/emails", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
      "Idempotency-Key": "bump/" + hash(identity),
    },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw invalid(
      "Resend declined the email. Check the sender domain, recipient, key permissions and account quota in Resend.",
    );
  const { id } = await response.json();
  if (typeof id !== "string") throw invalid("Resend returned an unexpected response.");
  return { id };
}
