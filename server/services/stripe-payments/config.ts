import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import Stripe from "stripe";
import type { ClientSession } from "mongoose";
import { z } from "zod";
import Workspace from "../../models/Workspace.mongoose.js";
import WorkspaceMember from "../../models/WorkspaceMember.mongoose.js";
import { ProjectStripe } from "../../models/ProjectStripe.mongoose.js";
import { AppDatabaseError } from "../app-database/config.js";
import { isLocalMode } from "../../local/config.js";
import type { PaymentMode, StripeState } from "../../../src/lib/builder/stripe-payments.js";

export const fail = (message: string, status = 400) => new AppDatabaseError(message, "STRIPE_PAYMENTS", status);
export const stripeMode = z.enum(["test", "live"]);
export const objectId = z.string().regex(/^[a-f0-9]{24}$/);
export const stripeConfigured = () => (process.env.BUMP_DATABASE_ROLE_SECRET?.length ?? 0) >= 32;
export const stripeEnabled = async (workspaceId: string) =>
  Boolean(await Workspace.exists({ _id: workspaceId, stripeConnectorEnabled: { $ne: false } }));
export async function stripeWorkspaceAccess(workspaceId: string, userId: string) {
  if (!objectId.safeParse(workspaceId).success) throw fail("Workspace not found.", 404);
  const member = await WorkspaceMember.findOne({ workspaceId, userId }).select("role").lean();
  if (!member) throw fail("Workspace membership is required.", 403);
  return ["owner", "admin"].includes(member.role);
}
export async function requireStripeEnabled(workspaceId: string) {
  if (!await stripeEnabled(workspaceId)) throw fail("Stripe is disabled for this workspace.", 403);
}
type Encrypted = { ciphertext: string; iv: string; tag: string };
function vaultKey(projectId: string, mode: PaymentMode, purpose: string) {
  if (!stripeConfigured()) throw fail("Stripe credential storage is unavailable.", 503);
  return Buffer.from(hkdfSync("sha256", process.env.BUMP_DATABASE_ROLE_SECRET!,
    Buffer.from(JSON.stringify([process.env.BUMPAI_ENVIRONMENT || (isLocalMode() ? "local" : "default"), projectId, mode])),
    "bump-project-stripe-v1:" + purpose, 32));
}
export function seal(value: string, projectId: string, mode: PaymentMode, purpose: string): Encrypted {
  const key = vaultKey(projectId, mode, purpose), iv = randomBytes(12);
  try {
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    return { ciphertext: Buffer.concat([cipher.update(value), cipher.final()]).toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
  } finally { key.fill(0); }
}
export function open(value: Encrypted, projectId: string, mode: PaymentMode, purpose: string) {
  const key = vaultKey(projectId, mode, purpose);
  try {
    const cipher = createDecipheriv("aes-256-gcm", key, Buffer.from(value.iv, "base64"));
    cipher.setAuthTag(Buffer.from(value.tag, "base64"));
    return Buffer.concat([cipher.update(Buffer.from(value.ciphertext, "base64")), cipher.final()]).toString("utf8");
  } finally { key.fill(0); }
}
export function stripeClient(key: string) {
  return new Stripe(key, { timeout: 10_000, maxNetworkRetries: 1, telemetry: false });
}
export function keyMode(key: string): PaymentMode {
  const match = /^(?:rk|sk)_(test|live)_[A-Za-z0-9]{16,240}$/.exec(key);
  if (!match) throw fail("Enter a Stripe restricted API key for this environment.");
  return stripeMode.parse(match[1]);
}
export async function prepareStripeConnection(projectId: string, workspaceId: string, mode: PaymentMode, key: string) {
  await requireStripeEnabled(workspaceId);
  if (keyMode(key) !== mode) throw fail("The key does not match the selected payment mode.");
  if (mode === "live" && isLocalMode()) throw fail("Live Stripe keys are unavailable in local development.");
  if (!stripeConfigured()) throw fail("Stripe credential storage is unavailable.", 503);
  const account = await stripeClient(key).accounts.retrieveCurrent();
  if (!/^acct_[A-Za-z0-9]+$/.test(account.id)) throw fail("Stripe did not return an account.", 422);
  const encrypted = seal(key, projectId, mode, "api-key");
  await ProjectStripe.init();
  return { accountId: account.id, chargesEnabled: account.charges_enabled, encrypted };
}
export async function saveStripeConnection(projectId: string, mode: PaymentMode, data: Awaited<ReturnType<typeof prepareStripeConnection>>, session?: ClientSession) {
  const prior = await ProjectStripe.findOne({ projectId, mode }, null, { session }).lean();
  if (prior && prior.accountId !== data.accountId) throw fail("Disconnect this mode before switching Stripe accounts.", 409);
  if (prior) {
    const changed = await ProjectStripe.updateOne({ _id: prior._id, revision: prior.revision }, {
      $set: { key: data.encrypted, chargesEnabled: data.chargesEnabled, revision: randomUUID(), liveEnabled: false },
    }, { session });
    if (!changed.modifiedCount) throw fail("The connection changed. Refresh and try again.", 409);
  } else {
    await ProjectStripe.create([{ projectId, mode, accountId: data.accountId, chargesEnabled: data.chargesEnabled, key: data.encrypted, revision: randomUUID() }], { session });
  }
}
export async function stripeConnection(projectId: string, mode: PaymentMode) {
  const connection = await ProjectStripe.findOne({ projectId, mode }).select("+key").lean();
  if (!connection?.key) throw fail("Connect Stripe in this payment mode first.", 409);
  const key = open(connection.key, projectId, mode, "api-key");
  if (keyMode(key) !== mode) throw fail("This Stripe connection does not match the payment mode.", 409);
  return { connection, stripe: stripeClient(key) };
}
export async function stripeState(projectId: string, workspaceId: string, canManage: boolean): Promise<StripeState> {
  const [enabled, rows] = await Promise.all([stripeEnabled(workspaceId), ProjectStripe.find({ projectId }).lean()]);
  const read = (mode: PaymentMode) => {
    const row = rows.find(item => item.mode === mode);
    return row ? { accountId: row.accountId, chargesEnabled: Boolean(row.chargesEnabled), webhook: Boolean(row.webhookReceivedAt), liveEnabled: Boolean(row.liveEnabled),
      ...(canManage && row.createdAt ? { connectedAt: row.createdAt.toISOString() } : {}) } : null;
  };
  return { enabled, canManage, configured: stripeConfigured(), test: read("test"), live: read("live") };
}
export function stripeWebhookError(error: unknown, access: "read" | "write") {
  if (error instanceof Stripe.errors.StripeError && error.statusCode === 403) {
    return fail(`The connected Stripe key needs Webhook Endpoints ${access} permission. Update the key permissions in Stripe, then try again.`, 422);
  }
  return error;
}
export function stripeError(error: unknown) {
  if (error instanceof AppDatabaseError) return error;
  if (error instanceof z.ZodError) return fail("Check the Stripe options and try again.");
  if (error instanceof Stripe.errors.StripeError) {
    if ([401, 403].includes(error.statusCode ?? 0)) return fail("Stripe rejected the key or its permissions. Check the restricted key in Stripe.", 422);
    if (error.statusCode === 404) return fail("Stripe could not find this resource in the connected account and mode.", 404);
    if (error.statusCode === 400) return fail("Stripe rejected the settings. Review the product, price, and account options in Stripe.", 422);
  }
  return fail("Stripe payments are temporarily unavailable. Try again.", 503);
}
