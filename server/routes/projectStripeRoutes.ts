import express, { type Request } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import mongoose from "mongoose";
import Workspace from "../models/Workspace.mongoose.js";
import { ProjectStripe } from "../models/ProjectStripe.mongoose.js";
import { ConnectorLinkRequestModel } from "../models/ConnectorLinkRequest.mongoose.js";
import { additionalEvents, editStripeWebhook, stripeWebhookUrl, webhookSpec } from "../services/stripe-payments/checkout.js";
import { prepareStripeConnection, saveStripeConnection, fail, objectId, requireStripeEnabled, stripeConnection, stripeEnabled, stripeError, stripeMode, stripeState, stripeWebhookError, stripeWorkspaceAccess } from "../services/stripe-payments/config.js";
import { paymentReport } from "../services/stripe-payments/report.js";
import { isLocalMode } from "../local/config.js";

const canManage = (req: Request) => ["owner", "admin"].includes(req.userProjectRole || "");
const projectId = (req: Request) => String(req.project._id);
const workspaceId = (req: Request) => String(req.project.workspaceId);
function manage(req: Request) {
  if (!canManage(req)) throw fail("Only project owners and workspace admins can manage Stripe.", 403);
}
const modeFrom = (req: Request) => stripeMode.parse(req.query.mode ?? "test");
function action(run: (req: Request) => unknown) {
  return async (req: Request, res: express.Response) => {
    res.set("Cache-Control", "private, no-store");
    try { res.json(await run(req)); }
    catch (error) { const safe = stripeError(error); res.status(safe.statusCode).json({ error: safe.message }); }
  };
}
const limiter = () => rateLimit({ windowMs: 60_000, limit: 50, keyGenerator: req => req.userId! });
export const workspaceStripeRoutes = express.Router({ mergeParams: true });
workspaceStripeRoutes.use(limiter());
workspaceStripeRoutes.get("/", action(async req => {
  const id = String(req.params.workspaceId);
  const canManage = await stripeWorkspaceAccess(id, req.userId!);
  return { canManage, enabled: await stripeEnabled(id) };
}));
workspaceStripeRoutes.patch("/", action(async req => {
  const id = String(req.params.workspaceId);
  if (!await stripeWorkspaceAccess(id, req.userId!)) throw fail("Only workspace owners and admins can enable or disable Stripe.", 403);
  const { enabled } = z.strictObject({ enabled: z.boolean() }).parse(req.body);
  await Workspace.updateOne({ _id: id }, { $set: { stripeConnectorEnabled: enabled } });
  return { enabled, canManage: true };
}));

export const projectStripeRoutes = express.Router({ mergeParams: true });
projectStripeRoutes.use(limiter());
projectStripeRoutes.get("/", action(req => stripeState(projectId(req), workspaceId(req), canManage(req))));
projectStripeRoutes.post("/connection", action(async req => {
  manage(req);
  const { key, mode, requestId } = z.strictObject({ key: z.string().trim().max(256), mode: stripeMode, requestId: objectId.optional() }).parse(req.body);
  const filter = requestId ? { _id: requestId, projectId: projectId(req), userId: req.userId, connector: "stripe" as const, status: "pending" as const, expiresAt: { $gt: new Date() } } : null;
  if (filter && (mode !== "test" || !await ConnectorLinkRequestModel.exists(filter))) throw fail("This Stripe connection request has expired.", 404);
  const prepared = await prepareStripeConnection(projectId(req), workspaceId(req), mode, key);
  if (filter) {
    await mongoose.connection.transaction(async session => {
      const claimed = await ConnectorLinkRequestModel.updateOne(filter, { $set: { status: "linked" } }, { session });
      if (!claimed.modifiedCount) throw fail("This Stripe connection request has expired.", 409);
      await saveStripeConnection(projectId(req), mode, prepared, session);
    });
  } else await saveStripeConnection(projectId(req), mode, prepared);
  return stripeState(projectId(req), workspaceId(req), true);
}));
projectStripeRoutes.post("/disconnect", action(async req => {
  manage(req);
  z.strictObject({ confirmation: z.literal("DISCONNECT") }).parse(req.body);
  const mode = modeFrom(req);
  const connection = await ProjectStripe.findOne({ projectId: projectId(req), mode }).lean();
  if (!connection) return { disconnected: true };
  let webhookRemoved = true;
  if (connection.webhookId) {
    const { stripe } = await stripeConnection(projectId(req), mode);
    try { await stripe.webhookEndpoints.del(connection.webhookId); }
    catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status !== 404 && status !== 401 && status !== 403) throw error;
      webhookRemoved = status === 404;
    }
  }
  const removed = await ProjectStripe.deleteOne({ _id: connection._id, revision: connection.revision });
  if (!removed.deletedCount) throw fail("This connection changed. Refresh and try again.", 409);
  return { disconnected: true, webhookRemoved };
}));
projectStripeRoutes.get("/report", action(async req => {
  manage(req);
  const days = z.enum(["7", "30", "90"]).parse(req.query.days ?? "7");
  const mode = modeFrom(req);
  const { stripe, connection } = await stripeConnection(projectId(req), mode);
  return paymentReport(stripe, projectId(req), connection.accountId, mode, Number(days));
}));
projectStripeRoutes.get("/webhook", action(async req => {
  manage(req);
  await requireStripeEnabled(workspaceId(req));
  const mode = modeFrom(req);
  const { stripe, connection } = await stripeConnection(projectId(req), mode);
  const endpoint = connection.webhookId ? await stripe.webhookEndpoints.retrieve(connection.webhookId).catch(error => { throw stripeWebhookError(error, "read"); }) : null;
  return { url: stripeWebhookUrl(projectId(req), mode), events: additionalEvents.filter(event => endpoint?.enabled_events.includes(event)), active: endpoint?.status === "enabled", verified: Boolean(connection.webhookReceivedAt) };
}));
projectStripeRoutes.put("/webhook", action(async req => {
  manage(req);
  await requireStripeEnabled(workspaceId(req));
  const { mode, events } = webhookSpec.parse(req.body);
  return editStripeWebhook(projectId(req), mode, events).catch(error => { throw stripeWebhookError(error, "write"); });
}));
projectStripeRoutes.patch("/live", action(async req => {
  manage(req);
  const { enabled } = z.strictObject({ enabled: z.boolean() }).parse(req.body);
  if (!enabled) {
    await ProjectStripe.updateOne({ projectId: projectId(req), mode: "live" }, { $set: { liveEnabled: false } });
    return { enabled: false };
  }
  await requireStripeEnabled(workspaceId(req));
  if (isLocalMode() || !req.project.publishedUrl || (req.project.publishVisibility ?? "public") !== "public") throw fail("Publish a public website before enabling live Checkout.", 409);
  const { stripe, connection } = await stripeConnection(projectId(req), "live");
  const account = await stripe.accounts.retrieveCurrent();
  const endpoint = connection.webhookId && await stripe.webhookEndpoints.retrieve(connection.webhookId);
  if (account.id !== connection.accountId || !account.charges_enabled || !connection.webhookReceivedAt || !endpoint || endpoint.status !== "enabled" || endpoint.url !== stripeWebhookUrl(projectId(req), "live"))
    throw fail("Stripe must allow charges and deliver a signed webhook before you go live.", 409);
  const result = await ProjectStripe.updateOne({ _id: connection._id, revision: connection.revision }, { $set: { liveEnabled: true, chargesEnabled: true } });
  if (!result.matchedCount) throw fail("The Stripe connection changed. Check readiness again.", 409);
  return { enabled: true };
}));
