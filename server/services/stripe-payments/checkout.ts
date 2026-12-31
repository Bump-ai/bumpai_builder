import { createHash, timingSafeEqual } from "node:crypto";
import Stripe from "stripe";
import { z } from "zod";
import type { IProjectMetadata } from "../../models/ProjectMetadata.mongoose.js";
import { ProjectStripe, ProjectStripeOrder, type StripeOrderRecord, type StripeOrderStatus } from "../../models/ProjectStripe.mongoose.js";
import { appCallback, platformOrigin } from "../app-auth/policy.js";
import { localPreviewUrl } from "../../local/contentUrls.js";
import { isLocalMode } from "../../local/config.js";
import { fail, open, seal, stripeClient, stripeConnection, stripeMode } from "./config.js";
import { priceId, projectPrice } from "./catalog.js";
import type { PaymentMode } from "../../../src/lib/builder/stripe-payments.js";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const checkoutProof = z.string().regex(/^[a-f0-9]{64}$/);
export const checkoutOrderId = z.uuid();
const checkoutInput = z.strictObject({ priceId, livePriceId: priceId.optional(), orderId: checkoutOrderId, proof: checkoutProof });
const statusInput = z.strictObject({ orderId: checkoutOrderId, proof: checkoutProof });
const matchesHash = (value: string, expected: string) => /^[a-f0-9]{64}$/.test(expected) &&
  timingSafeEqual(Buffer.from(hash(value), "hex"), Buffer.from(expected, "hex"));
const returnProof = (proof: string) => hash("bump-checkout-return:" + proof);
const idOf = (item: string | { id: string } | null | undefined) => typeof item === "string" ? item : item?.id;
const url = (projectId: string, action: string) => platformOrigin() + "/api/app-payments/" + projectId + "/" + action;
export const stripeWebhookUrl = (projectId: string, mode: PaymentMode) => url(projectId, "webhook/" + mode);
const requiredEvents = ["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed", "checkout.session.expired"] as const;
export const additionalEvents = ["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "invoice.paid", "invoice.payment_failed", "refund.created", "refund.updated", "charge.dispute.created"] as const;

export async function checkoutOrigin(project: IProjectMetadata, origin: unknown) {
  if (typeof origin !== "string" || origin === "null") throw fail("Open checkout from this project's preview or website.", 403);
  try {
    // Saved local run previews use a separate host per run, scoped to the same project.
    if (isLocalMode()) {
      const parsedOrigin = new URL(origin);
      const projectId = String(project._id);
      const id = new RegExp("^proj-" + projectId + "-([a-f0-9]{32})\\.bump\\.localhost$").exec(parsedOrigin.hostname)?.[1];
      if (id && new URL(localPreviewUrl(projectId, id)).origin === origin) return origin;
    }
    const parsed = await appCallback(origin + "/?bump_auth=verify", project);
    if (parsed.origin !== origin) throw new Error();
    return parsed.origin;
  } catch { throw fail("This website is not an allowed checkout origin for the project.", 403); }
}
export function canTakeLivePayments(project: Pick<IProjectMetadata, "publishedUrl" | "publishVisibility" | "customDomain" | "customDomainStatus">, origin: string) {
  return (project.publishVisibility ?? "public") === "public" && Boolean(
    (project.publishedUrl && new URL(project.publishedUrl).origin === origin) ||
    (project.customDomainStatus === "active" && origin === "https://" + project.customDomain)
  );
}
export async function createCheckout(project: IProjectMetadata, origin: string, input: unknown) {
  const { orderId, priceId: selectedPrice, livePriceId, proof } = checkoutInput.parse(input);
  if (project.status === "archived") throw fail("Checkout is unavailable for this archived project.", 409);
  const projectId = String(project._id);
  // Preview, runner, and private publishing URLs can never select a live key.
  const live = !isLocalMode() && canTakeLivePayments(project, origin) &&
    await ProjectStripe.exists({ projectId, mode: "live", liveEnabled: true });
  const mode: PaymentMode = live ? "live" : "test";
  const { connection, stripe } = await stripeConnection(projectId, mode);
  if (mode === "live" && (!connection.liveEnabled || !connection.chargesEnabled || !connection.webhookReceivedAt))
    throw fail("Live checkout is not ready.", 409);
  if (mode === 'live' && !livePriceId) throw fail('Set up a live price for this product before taking payments.', 409);
  const { price, product } = await projectPrice(stripe, projectId, mode, mode === 'live' ? livePriceId! : selectedPrice);
  if (price.recurring && !connection.webhookReceivedAt) throw fail("Verify a signed Stripe webhook before accepting subscriptions.", 409);
  const proofHash = hash(proof), returnHash = hash(returnProof(proof));
  const identity = { _id: orderId, projectId, mode, accountId: connection.accountId, proofHash, priceId: price.id };
  try {
    await ProjectStripeOrder.updateOne(identity, { $setOnInsert: { returnHash, amount: price.unit_amount!, currency: price.currency, product: product.name } }, { upsert: true });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000 || !await ProjectStripeOrder.exists(identity)) throw fail("Start a fresh checkout.", 409);
  }
  const order = await ProjectStripeOrder.findOne(identity).lean();
  if (!order || order.status !== "open" || Date.now() - order.createdAt.getTime() > 25 * 60_000) throw fail("Start a fresh checkout.", 409);
  const metadata = { bump_project: projectId, bump_order: orderId };
  const returnBase = url(projectId, "return") + "?order=" + orderId + "&receipt=" + returnProof(proof);
  const session = order.sessionId ? await stripe.checkout.sessions.retrieve(order.sessionId) :
    await stripe.checkout.sessions.create({
      mode: price.recurring ? "subscription" : "payment",
      line_items: [{ price: price.id, quantity: 1 }],
      client_reference_id: orderId, metadata,
      ...(price.recurring ? { subscription_data: { metadata } } : { payment_intent_data: { metadata }, adaptive_pricing: { enabled: false } }),
      integration_identifier: "bump_checkout_" + Array.from(hash(orderId).slice(0, 8), char => String.fromCharCode(97 + parseInt(char, 16))).join(""),
      automatic_tax: { enabled: false },
      success_url: returnBase + "&session_id={CHECKOUT_SESSION_ID}",
      cancel_url: returnBase + "&canceled=1",
      expires_at: Math.floor(order.createdAt.getTime() / 1000) + 3600,
    }, { idempotencyKey: "bump:checkout:" + orderId });
  if (session.livemode !== (mode === "live") || session.status !== "open" || !session.url || new URL(session.url).origin !== "https://checkout.stripe.com")
    throw fail("Stripe did not return an available Checkout page.", 422);
  await ProjectStripeOrder.updateOne({ ...identity, $or: [{ sessionId: { $exists: false } }, { sessionId: session.id }] }, { $set: { sessionId: session.id } });
  return { orderId, mode, url: session.url };
}

type CheckoutEvidence = Pick<Stripe.Checkout.Session, "id" | "client_reference_id" | "metadata" | "livemode" | "mode" | "currency" | "amount_subtotal" | "status" | "payment_status"> &
  Partial<Pick<Stripe.Checkout.Session, "total_details" | "customer_details" | "payment_intent" | "subscription">> & {
    line_items?: { has_more: boolean; data: { quantity: number | null; price: { id: string } | null }[] };
  };
export function orderUpdate(session: CheckoutEvidence, order: StripeOrderRecord, event?: string): Partial<StripeOrderRecord> | null {
  const line = session.line_items?.data?.[0];
  if ((order.sessionId && order.sessionId !== session.id) || session.client_reference_id !== order._id ||
    session.metadata?.bump_project !== order.projectId || session.metadata.bump_order !== order._id ||
    session.livemode !== (order.mode === "live") || !["payment", "subscription"].includes(session.mode) ||
    session.currency !== order.currency || session.amount_subtotal !== order.amount ||
    session.line_items?.data.length !== 1 || session.line_items.has_more || line?.price?.id !== order.priceId || line.quantity !== 1)
    return null;
  const status: StripeOrderStatus = session.status === "complete" && session.payment_status === "paid" ? "paid"
    : event === "checkout.session.async_payment_failed" ? "failed"
    : session.status === "expired" ? "expired" : session.status === "complete" ? "pending" : "open";
  return { status, sessionId: session.id, ...(status === "paid" ? {
    paidAt: new Date(), tax: session.total_details?.amount_tax || 0,
    email: session.customer_details?.email || "", paymentIntent: idOf(session.payment_intent),
    subscription: idOf(session.subscription),
  } : {}) };
}
async function reconcile(order: StripeOrderRecord, stripe: Stripe, sessionId: string, event?: string) {
  if (order.status === "paid") return order;
  const session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ["line_items"] });
  const update = orderUpdate(session, order, event);
  if (!update) throw fail("Stripe could not verify this order.", 422);
  // A delayed unpaid event or poll must not undo a settled or terminal order.
  const allowed: StripeOrderStatus[] = update.status === "paid" ? ["open", "pending", "failed", "expired", "canceled"]
    : update.status === "open" ? ["open"] : ["open", "pending"];
  return await ProjectStripeOrder.findOneAndUpdate({ _id: order._id, status: { $in: allowed } }, { $set: update }, { returnDocument: "after" }).lean()
    ?? await ProjectStripeOrder.findById(order._id).lean() ?? order;
}
const checkoutMessages: Record<StripeOrderStatus, string> = {
  open: "Payment not confirmed. Return to Stripe Checkout to continue or retry your card.",
  pending: "Payment pending. We’ll update this when Stripe confirms the payment.",
  paid: "Payment confirmed.",
  canceled: "Checkout canceled. You can start a new checkout.",
  expired: "Checkout expired. Start a new checkout to try again.",
  failed: "Payment failed. Start a new checkout to try again.",
};
const publicStatus = (order: StripeOrderRecord) => ({
  orderId: order._id, status: order.status, mode: order.mode, product: order.product,
  amount: order.amount, currency: order.currency, message: checkoutMessages[order.status],
});
export async function checkCheckout(project: IProjectMetadata, input: unknown) {
  const { orderId, proof } = statusInput.parse(input);
  const order = await ProjectStripeOrder.findOne({ _id: orderId, projectId: String(project._id), proofHash: hash(proof) }).lean();
  if (!order) throw fail("Checkout not found.", 404);
  if (["paid", "canceled", "expired", "failed"].includes(order.status) || !order.sessionId) return publicStatus(order);
  const { connection, stripe } = await stripeConnection(order.projectId, order.mode);
  if (connection.accountId !== order.accountId) throw fail("This checkout uses a different Stripe account.", 409);
  return publicStatus(await reconcile(order, stripe, order.sessionId));
}
export async function checkoutReturn(projectId: string, query: Record<string, unknown>) {
  const orderId = checkoutOrderId.parse(query.order), proof = checkoutProof.parse(query.receipt);
  const order = await ProjectStripeOrder.findOne({ _id: orderId, projectId }).select("+returnHash").lean();
  if (!order || !matchesHash(proof, order.returnHash)) throw fail("Checkout not found.", 404);
  const receipt = (status: StripeOrderStatus) => ({ status, mode: order.mode });
  if (query.canceled === "1") {
    if (order.status !== "open") return receipt(order.status);
    // Treat this as a UI cancellation, not proof of payment state. A later
    // authoritative paid event or paid return may still settle the order.
    const canceled = await ProjectStripeOrder.findOneAndUpdate({ _id: orderId, status: "open" }, { $set: { status: "canceled" } }, { returnDocument: "after" }).lean();
    return receipt(canceled?.status ?? (await ProjectStripeOrder.findById(orderId).lean())?.status ?? "canceled");
  }
  if (!order.sessionId || query.session_id !== order.sessionId) throw fail("Checkout not found.", 404);
  if (order.status === "paid") return receipt("paid");
  const { connection, stripe } = await stripeConnection(projectId, order.mode);
  if (connection.accountId !== order.accountId) throw fail("Checkout not found.", 404);
  return receipt((await reconcile(order, stripe, order.sessionId)).status);
}

export async function editStripeWebhook(projectId: string, mode: PaymentMode, events: (typeof additionalEvents[number])[]) {
  events = [...new Set(events)].sort();
  const endpointUrl = stripeWebhookUrl(projectId, mode);
  if (!endpointUrl.startsWith("https://")) throw fail("Stripe needs a public HTTPS callback. Use Stripe CLI forwarding for local testing.", 409);
  const { stripe, connection } = await stripeConnection(projectId, mode);
  const enabled_events = [...requiredEvents, ...events] as Stripe.WebhookEndpointCreateParams.EnabledEvent[];
  if (connection.webhookId) {
    await stripe.webhookEndpoints.update(connection.webhookId, { url: endpointUrl, enabled_events, disabled: false });
    await ProjectStripe.updateOne({ _id: connection._id, revision: connection.revision }, { $set: { webhookUrl: endpointUrl } });
  } else {
    const created = await stripe.webhookEndpoints.create({ url: endpointUrl, enabled_events,
      metadata: { bump_project: projectId, bump_mode: mode } }, { idempotencyKey: "bump:webhook:" + projectId + ":" + connection.revision });
    if (!created.secret) throw fail("Stripe did not return a webhook signing secret. Check the endpoint in Stripe before retrying.", 422);
    const updated = await ProjectStripe.updateOne({ _id: connection._id, revision: connection.revision, webhookId: { $exists: false } }, {
      $set: { webhookId: created.id, webhookUrl: endpointUrl, webhookSecret: seal(created.secret, projectId, mode, "webhook") },
    });
    if (!updated.modifiedCount) throw fail("The Stripe connection changed. Check the endpoint in Stripe.", 409);
  }
  return { url: endpointUrl, events: enabled_events };
}

export async function processStripeWebhook(projectId: string, mode: PaymentMode, signature: string, body: Buffer) {
  const row = await ProjectStripe.findOne({ projectId, mode }).select("+webhookSecret").lean();
  if (!row?.webhookSecret) throw fail("Webhook not found.", 404);
  let event: Stripe.Event;
  try {
    event = stripeClient("unused").webhooks.constructEvent(body, signature, open(row.webhookSecret, projectId, mode, "webhook"));
    if (event.livemode !== (mode === "live") || (event.account && event.account !== row.accountId)) throw new Error();
  } catch { throw fail("Invalid Stripe webhook signature or mode.", 400); }
  if ((requiredEvents as readonly string[]).includes(event.type)) {
    const session = event.data.object as Stripe.Checkout.Session;
    if (session.metadata?.bump_project === projectId && checkoutOrderId.safeParse(session.metadata.bump_order).success) {
      const order = await ProjectStripeOrder.findOne({ _id: session.metadata.bump_order, projectId, mode, accountId: row.accountId }).lean();
      if (order) {
        const { connection, stripe } = await stripeConnection(projectId, mode);
        if (connection.accountId === row.accountId) await reconcile(order, stripe, session.id, event.type);
      }
    }
  }
  await ProjectStripe.updateOne({ _id: row._id, revision: row.revision }, { $set: { webhookReceivedAt: new Date() } });
}

export const webhookSpec = z.strictObject({ mode: stripeMode.default("test"), events: z.array(z.enum(additionalEvents)).max(additionalEvents.length).default([]) });
