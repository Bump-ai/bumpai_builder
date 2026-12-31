import Stripe from "stripe";
import { z } from "zod";
import { fail } from "./config.js";
import type { PaymentMode } from "../../../src/lib/builder/stripe-payments.js";

export const priceId = z.string().regex(/^price_[a-zA-Z0-9]{1,100}$/);
export const productId = z.string().regex(/^prod_[a-zA-Z0-9]{1,100}$/);
export const priceSpec = z.strictObject({
  amount: z.number().int().min(1).max(99_999_999), currency: z.string().regex(/^[a-z]{3}$/),
  interval: z.enum(["day", "week", "month", "year"]).optional(),
  taxBehavior: z.enum(["inclusive", "exclusive", "unspecified"]).optional(),
});
const noCredential = (text: string) => !/\b(?:(?:sk|rk)_(?:test|live)_|whsec_)[A-Za-z0-9]{10,}/i.test(text);
export const productSpec = z.strictObject({
  name: z.string().trim().min(1).max(120).refine(noCredential, "Do not enter credentials in product text."),
  description: z.string().trim().max(500).refine(noCredential, "Do not enter credentials in product text.").optional(),
  taxCode: z.string().regex(/^txcd_[0-9]{8}$/).optional(), price: priceSpec,
});
export const idempotency = z.uuid();
export const catalogTag = (projectId: string) => ({ bump_project: projectId });
const resourceMode = (live: boolean, mode: PaymentMode) => live === (mode === "live");

export async function projectPrice(stripe: Stripe, projectId: string, mode: PaymentMode, id: string) {
  const price = await stripe.prices.retrieve(priceId.parse(id), { expand: ["product"] });
  const product = price.product;
  if (typeof product === "string" || product.deleted || !product.active || !price.active ||
      product.metadata.bump_project !== projectId || !resourceMode(product.livemode, mode) ||
      !resourceMode(price.livemode, mode) || !price.unit_amount || price.billing_scheme !== "per_unit" || price.custom_unit_amount || price.transform_quantity)
    throw fail("Choose an active fixed Stripe price for this project.", 422);
  return { price, product };
}
function priceParams(price: z.infer<typeof priceSpec>): Omit<Stripe.PriceCreateParams, "product"> {
  return { unit_amount: price.amount, currency: price.currency,
    ...(price.interval ? { recurring: { interval: price.interval } } : {}),
    ...(price.taxBehavior ? { tax_behavior: price.taxBehavior } : {}) };
}
export async function createProduct(stripe: Stripe, projectId: string, input: z.infer<typeof productSpec>, requestId: string) {
  const product = await stripe.products.create({
    name: input.name, ...(input.description ? { description: input.description } : {}),
    ...(input.taxCode ? { tax_code: input.taxCode } : {}),
    metadata: catalogTag(projectId), default_price_data: priceParams(input.price) as Stripe.ProductCreateParams.DefaultPriceData,
  }, { idempotencyKey: `bump:${projectId}:product:${requestId}` });
  return { productId: product.id, name: product.name, priceId: typeof product.default_price === "string" ? product.default_price : product.default_price?.id };
}
export async function createPrice(stripe: Stripe, projectId: string, product: string, input: z.infer<typeof priceSpec>, requestId: string) {
  const existing = await stripe.products.retrieve(productId.parse(product));
  if (!existing.active || existing.metadata.bump_project !== projectId) throw fail("Choose a product created for this project.", 404);
  const price = await stripe.prices.create({ product, ...priceParams(input), metadata: catalogTag(projectId) },
    { idempotencyKey: `bump:${projectId}:price:${requestId}` });
  return { productId: product, priceId: price.id, amount: price.unit_amount, currency: price.currency };
}
async function findProjectProducts(stripe: Stripe, projectId: string) {
  const matches = await stripe.products.search({ query: `metadata['bump_project']:'${projectId}'`, limit: 100 });
  return { data: matches.data.filter(product => product.metadata.bump_project === projectId), hasMore: matches.has_more };
}
const productSummary = (product: Stripe.Product) => ({
  id: product.id, name: product.name, description: product.description || "", active: product.active,
  taxCode: typeof product.tax_code === "string" ? product.tax_code : product.tax_code?.id || "",
});
const priceSummary = (price: Stripe.Price) => ({ id: price.id, amount: price.unit_amount, currency: price.currency,
  active: price.active, interval: price.recurring?.interval ?? null });

export async function projectCatalog(stripe: Stripe, projectId: string) {
  const matches = await findProjectProducts(stripe, projectId);
  const products = await Promise.all(matches.data.slice(0, 30).map(async product => {
    const prices = await stripe.prices.list({ product: product.id, limit: 25 });
    return { ...productSummary(product), prices: prices.data.map(priceSummary) };
  }));
  return { products, truncated: matches.hasMore || matches.data.length > 30 };
}

export const stripeCatalogOperations = {
  GetPrices: { resource: "prices", description: "List prices for this project's products.", parameters: ["active", "currency", "type", "limit", "expand"] },
  GetProducts: { resource: "products", description: "List products created for this project.", parameters: ["active", "limit"] },
} as const;
const catalogLimit = z.number().int().min(1).max(100);
const productFilters = z.strictObject({ active: z.boolean().optional(), limit: catalogLimit.default(25) });
export const stripeCatalogRead = z.discriminatedUnion("operationId", [
  z.strictObject({ operationId: z.literal("GetProducts"), parameters: productFilters.prefault({}) }),
  z.strictObject({ operationId: z.literal("GetPrices"), parameters: productFilters.extend({
    currency: z.string().regex(/^[a-z]{3}$/).optional(), type: z.enum(["one_time", "recurring"]).optional(),
    expand: z.array(z.literal("data.product")).max(1).optional(),
  }).prefault({}) }),
]);

export async function readProjectCatalog(stripe: Stripe, projectId: string, request: z.infer<typeof stripeCatalogRead>) {
  const matches = await findProjectProducts(stripe, projectId);
  if (request.operationId === "GetProducts") {
    const { active, limit } = request.parameters;
    const products = matches.data.filter(product => active === undefined || product.active === active);
    return { products: products.slice(0, limit).map(productSummary), truncated: matches.hasMore || products.length > limit };
  }
  const { active, currency, type, limit, expand } = request.parameters;
  const prices = [];
  let truncated = matches.hasMore || matches.data.length > 30;
  for (const product of matches.data.slice(0, 30)) {
    if (prices.length === limit) { truncated = true; break; }
    const page = await stripe.prices.list({ product: product.id, active, currency, type, limit: limit - prices.length });
    truncated ||= page.has_more;
    prices.push(...page.data.map(price => ({ ...priceSummary(price), product: expand?.length ? productSummary(product) : product.id })));
  }
  return { prices, truncated };
}
