import path from "node:path";
import { z } from "zod";
import { databaseActor } from "../services/app-database/service.js";
import { platformOrigin } from "../services/app-auth/policy.js";
import { requestConnectorLink } from "../services/connectorLinkRequests.js";
import { ProjectStripe } from "../models/ProjectStripe.mongoose.js";
import { requireStripeEnabled, stripeConnection, stripeError, stripeMode, stripeState, stripeWebhookError } from "../services/stripe-payments/config.js";
import { createPrice, createProduct, idempotency, productId, productSpec, priceSpec, projectCatalog, readProjectCatalog, stripeCatalogOperations, stripeCatalogRead } from "../services/stripe-payments/catalog.js";
import { additionalEvents, editStripeWebhook, webhookSpec } from "../services/stripe-payments/checkout.js";

export const stripeToolNames = [
  "enable_stripe", "recommend_payment_provider", "stripe_list_catalog", "stripe_create_product",
  "stripe_batch_create_products", "stripe_create_price", "stripe_check_go_live", "stripe_edit_webhook", "setup_stripe_checkout",
  "stripe_get_account_info", "stripe_api_search", "stripe_api_details", "stripe_api_read", "stripe_implementation_planner",
] as const;

const mode = { type: "string", enum: ["test", "live"], description: "Defaults to test. Use live only when the owner specifically requests it." };
const price = { type: "object", properties: {
  amount: { type: "integer", description: "Amount in Stripe minor units, e.g. 500 for €5." },
  currency: { type: "string" }, interval: { type: "string", enum: ["day", "week", "month", "year"] },
  taxBehavior: { type: "string", enum: ["inclusive", "exclusive", "unspecified"] },
}, required: ["amount", "currency"], additionalProperties: false };
const product = { type: "object", properties: { name: { type: "string" }, description: { type: "string" },
  taxCode: { type: "string" }, price }, required: ["name", "price"], additionalProperties: false };
const actionId = { type: "string", description: "A stable UUID for this request. Reuse it when retrying the same write." };
const modeOnly = z.strictObject({ mode: stripeMode.default("test") });
const operationIds = Object.keys(stripeCatalogOperations) as (keyof typeof stripeCatalogOperations)[];
const operationId = z.enum(operationIds);
const operation = { type: "string", enum: operationIds };
const resources = ["products and prices", "products", "prices"] as const;
const paymentTypes = ["one_time", "subscription"] as const;
const readParameters = { type: "object", properties: { active: { type: "boolean" }, currency: { type: "string" },
  type: { type: "string", enum: ["one_time", "recurring"] }, limit: { type: "integer" },
  expand: { type: "array", items: { type: "string", enum: ["data.product"] } } }, additionalProperties: false };
const specs = {
  enable_stripe: { description: "Request the secure Stripe test-key card. Never ask for a key in chat. Stop and wait if a card is returned.", schema: z.strictObject({}), properties: {}, required: [] },
  recommend_payment_provider: { description: "Explain the payment provider supported by this connector.", schema: z.strictObject({}), properties: {}, required: [] },
  stripe_list_catalog: { description: "List this project's products and price IDs.", schema: modeOnly, properties: { mode }, required: [] },
  stripe_get_account_info: { description: "Check the connected Stripe account and whether it accepts charges. Call after connecting Stripe.", schema: modeOnly, properties: { mode }, required: [] },
  stripe_api_search: { description: "Find approved Stripe read operations for the project catalog.", schema: z.strictObject({
    intent: z.literal("list"), resource: z.enum(resources), limit: z.number().int().min(1).max(2).default(2),
  }), properties: { intent: { type: "string", enum: ["list"] }, resource: { type: "string", enum: resources }, limit: { type: "integer" } }, required: ["intent", "resource"] },
  stripe_api_details: { description: "Review the supported parameters for a catalog operation found by stripe_api_search.", schema: z.strictObject({ operationId }), properties: { operationId: operation }, required: ["operationId"] },
  stripe_api_read: { description: "Run a documented read for this project's products or prices. GetProducts accepts active and limit. GetPrices also accepts currency, type and expand.", schema: modeOnly.extend({ operationId, parameters: z.record(z.string(), z.unknown()).default({}) }), properties: { mode, operationId: operation, parameters: readParameters }, required: ["operationId"] },
  stripe_implementation_planner: { description: "Plan a Stripe Checkout setup for a one-time purchase or a subscription.", schema: z.strictObject({ paymentType: z.enum(paymentTypes) }), properties: { paymentType: { type: "string", enum: paymentTypes } }, required: ["paymentType"] },
  stripe_create_product: { description: "Create one Stripe product with a default price. Use a reviewed name, amount and currency.", schema: modeOnly.extend({ product: productSpec, requestId: idempotency }), properties: { mode, product, requestId: actionId }, required: ["product", "requestId"] },
  stripe_batch_create_products: { description: "Create up to 10 Stripe products with prices. Retry using the same UUID and ordered inputs after a partial failure.", schema: modeOnly.extend({ products: z.array(productSpec).min(1).max(10), requestId: idempotency }), properties: { mode, products: { type: "array", items: product }, requestId: actionId }, required: ["products", "requestId"] },
  stripe_create_price: { description: "Create a price for a product already owned by this project.", schema: modeOnly.extend({ productId, price: priceSpec, requestId: idempotency }), properties: { mode, productId: { type: "string" }, price, requestId: actionId }, required: ["productId", "price", "requestId"] },
  stripe_check_go_live: { description: "Check current live Stripe account readiness. This does not enable live payments or publish.", schema: z.strictObject({}), properties: {}, required: [] },
  stripe_edit_webhook: { description: "Create or edit the project's Stripe webhook, retaining all required Checkout events. Only apply at the owner's request.", schema: webhookSpec, properties: { mode, events: { type: "array", items: { type: "string", enum: additionalEvents } } }, required: [] },
  setup_stripe_checkout: { description: "Get a browser helper for this project to start and check hosted Stripe Checkout from preview and published apps. It contains no credentials. Save the returned source in the project and wire it into the checkout UI.", schema: z.strictObject({}), properties: {}, required: [] },
} as const;

export function stripeToolInput(name: string, input: unknown): Record<string, unknown> {
  const parsed = specs[name as keyof typeof specs].schema.parse(input);
  if (name === "stripe_api_read") {
    const { mode, ...request } = parsed as z.infer<typeof specs.stripe_api_read.schema>;
    return { mode, ...stripeCatalogRead.parse(request) };
  }
  return parsed;
}
export function createStripePaymentTools(workingDir: string, userId?: string) {
  const aiProjectId = path.basename(workingDir).replace(/^project-/, "");
  return stripeToolNames.map(name => ({
    name, description: specs[name].description,
    toGeminiFunction() {
      const { properties, required } = specs[name];
      return { name, description: this.description, parameters: { type: "object", properties, required: [...required], additionalProperties: false } };
    },
    async execute(raw: Record<string, unknown>) {
      try {
        const { project, projectId, userId: actor } = await databaseActor(aiProjectId, userId);
        const workspaceId = String(project.workspaceId);
        await requireStripeEnabled(workspaceId);
        const input = stripeToolInput(name, raw);
        if (name === "stripe_api_search") return { success: true, operations: operationIds
          .filter(id => input.resource === "products and prices" || stripeCatalogOperations[id].resource === input.resource)
          .slice(0, Number(input.limit)).map(id => ({ operationId: id, ...stripeCatalogOperations[id] })) };
        if (name === "stripe_api_details") {
          const id = operationId.parse(input.operationId);
          return { success: true, operationId: id, ...stripeCatalogOperations[id] };
        }
        if (name === "stripe_implementation_planner") return { success: true, paymentType: input.paymentType, steps: [
          "Connect and verify a restricted test Stripe account.", "Look up the project's active prices and create a price only if needed.",
          input.paymentType === "subscription" ? "Configure and verify the signed webhook before testing a recurring price." : "Configure a signed webhook before enabling fulfillment.",
          "Wire the Checkout helper and test purchase, cancel and retry in an unpublished preview.",
        ] };
        if (name === "recommend_payment_provider") return { success: true, provider: "Stripe", description: "Use a self-managed Stripe account for one-time purchases or recurring prices. Checkout opens in its own browser tab from preview. Configure a signed webhook for fulfillment. This connector does not provision Stripe accounts." };
        if (name === "enable_stripe") {
          if (!await ProjectStripe.exists({ projectId, mode: "test" }))
            return requestConnectorLink(project, actor, "stripe", "Enter a Stripe test key to use Checkout from this project.");
          return { success: true, state: await stripeState(projectId, workspaceId, true) };
        }
        if (name === "setup_stripe_checkout") {
          if (!await ProjectStripe.exists({ projectId, mode: "test" }))
            return requestConnectorLink(project, actor, "stripe", "Connect a Stripe test account to set up Checkout.");
          const { stripeBrowserSource } = await import("../services/stripe-payments/browser.js");
          return { success: true, path: "src/lib/stripe-checkout.js", source: stripeBrowserSource(platformOrigin(), projectId),
            usage: "Call beginCheckout(priceId, livePriceId?) directly in the click handler before any await. Keep its reference in memory. Immediately show Payment not confirmed in an accessible status region. Render the message from checkoutStatus(reference) as it polls and on tab focus. Keep an Open Stripe Checkout link while the order is open so buyers can retry a declined card in the same session or open Checkout if popups are blocked. An open session is not a completed payment. Mark preview purchases as test payments. Fulfill only verified paid orders using a signed webhook. Product amounts and return URLs are controlled by the server." };
        }
        if (name === "stripe_check_go_live") {
          const row = await ProjectStripe.findOne({ projectId, mode: "live" }).lean();
          if (!row) return { success: true, ready: false, reason: "Connect a live restricted key in Payments." };
          const { stripe, connection } = await stripeConnection(projectId, "live");
          const [account, endpoint] = await Promise.all([stripe.accounts.retrieveCurrent(),
            connection.webhookId ? stripe.webhookEndpoints.retrieve(connection.webhookId) : null]);
          return { success: true, ready: Boolean(project.publishedUrl && (project.publishVisibility ?? "public") === "public" && account.charges_enabled && endpoint?.status === "enabled" && endpoint.url === connection.webhookUrl && connection.webhookReceivedAt),
            chargesEnabled: account.charges_enabled, signedWebhookReceived: Boolean(connection.webhookReceivedAt),
            endpointEnabled: endpoint?.status === "enabled", published: Boolean(project.publishedUrl && (project.publishVisibility ?? "public") === "public"), liveEnabled: Boolean(connection.liveEnabled) };
        }
        const paymentMode = stripeMode.parse(input.mode);
        if (!await ProjectStripe.exists({ projectId, mode: paymentMode })) {
          if (paymentMode === "test") return requestConnectorLink(project, actor, "stripe", "Connect a test Stripe account to continue.");
          return { success: false, error: "Connect a live Stripe key from the Payments panel first." };
        }
        const { stripe } = await stripeConnection(projectId, paymentMode);
        if (name === "stripe_get_account_info") {
          const account = await stripe.accounts.retrieveCurrent();
          return { success: true, mode: paymentMode, accountId: account.id, chargesEnabled: account.charges_enabled };
        }
        if (name === "stripe_api_read") {
          const { mode: _mode, ...request } = input;
          return { success: true, ...await readProjectCatalog(stripe, projectId, stripeCatalogRead.parse(request)) };
        }
        if (name === "stripe_list_catalog") return { success: true, ...await projectCatalog(stripe, projectId) };
        if (name === "stripe_create_product") return { success: true, ...await createProduct(stripe, projectId, productSpec.parse(input.product), String(input.requestId)) };
        if (name === "stripe_create_price") return { success: true, ...await createPrice(stripe, projectId, String(input.productId), priceSpec.parse(input.price), String(input.requestId)) };
        if (name === "stripe_edit_webhook") return { success: true, ...await editStripeWebhook(projectId, paymentMode, webhookSpec.parse(input).events) };
        const results = [];
        for (const [index, item] of z.array(productSpec).parse(input.products).entries()) {
          try { results.push(await createProduct(stripe, projectId, item, String(input.requestId) + ":" + index)); }
          catch (error) { return { success: false, error: stripeError(error).message, created: results, failedIndex: index }; }
        }
        return { success: true, products: results };
      } catch (error) {
        return { success: false, error: stripeError(name === "stripe_edit_webhook" ? stripeWebhookError(error, "write") : error).message };
      }
    },
  }));
}
