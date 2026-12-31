export const stripePermissions = [
  { key: "enableStripe", title: "Enable Stripe", description: "Enable Stripe payments for a project." },
  { key: "recommendPaymentProvider", title: "Recommend payment provider", description: "Suggest which payment provider to use." },
  { key: "stripeCreateProduct", title: "Create product", description: "Create a product with a price." },
  { key: "stripeBatchCreateProducts", title: "Batch create products", description: "Create multiple products with prices." },
  { key: "stripeCreatePrice", title: "Create price", description: "Create a price for an existing project product." },
  { key: "stripeCheckGoLive", title: "Check go-live status", description: "Check whether live payments are ready." },
  { key: "stripeEditWebhook", title: "Edit webhook", description: "Subscribe the payments webhook to more Stripe events." },
  { key: "stripeGetAccountInfo", title: "Get stripe account info", description: "Check the Stripe account connected to this project." },
  { key: "stripeApiSearch", title: "Stripe api search", description: "Find supported Stripe catalog operations." },
  { key: "stripeApiDetails", title: "Stripe api details", description: "Review an operation and its supported parameters." },
  { key: "stripeApiRead", title: "Stripe api read", description: "Read Stripe products and prices for this project." },
] as const;
export type StripePermission = typeof stripePermissions[number]["key"];
export const stripeProductDocs = "https://docs.stripe.com/products-prices/overview";
export const stripeTimelineLabels = {
  enable_stripe: "Checked Stripe connection", recommend_payment_provider: "Recommended a payment provider",
  stripe_get_account_info: "Get stripe account info", stripe_api_search: "Stripe api search",
  stripe_api_details: "Stripe api details", stripe_api_read: "Stripe api read",
  stripe_implementation_planner: "Stripe implementation planner", stripe_list_catalog: "Read Stripe products and prices",
  stripe_create_product: "Created Stripe product and price", stripe_batch_create_products: "Created Stripe products and prices",
  stripe_create_price: "Created Stripe price", stripe_check_go_live: "Checked Stripe go-live status",
  stripe_edit_webhook: "Updated Stripe webhook", setup_stripe_checkout: "Prepared Stripe Checkout",
} as const;
export const isStripeTimelineTool = (name: string): name is keyof typeof stripeTimelineLabels => Object.hasOwn(stripeTimelineLabels, name);
export type StripeDetailField = { label: string; value: string };
const labels = ["Mode", "Account", "Charges enabled", "Intent", "Resource", "Limit", "Stripe API operation ID", "Active", "Currency", "Type", "Expand", "Name", "Description", "Price", "Product ID", "Price ID", "Products", "Events", "Results", "Payment type"];
export function publicStripeText(value: unknown) {
  return typeof value === "string" ? value.replace(/\b(?:(?:sk|rk|pk)_(?:test|live)_|whsec_|cs_(?:test|live)_)[\w-]+/gi, "[hidden]").slice(0, 500) : "";
}
export function readStripeDetailFields(value: unknown): StripeDetailField[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 16).flatMap(field => {
    const text = publicStripeText(field?.value);
    return text && labels.includes(field?.label) ? [{ label: field.label, value: text }] : [];
  });
}
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
export function stripeDetailFields(input: Record<string, unknown>): StripeDetailField[] {
  const fields: StripeDetailField[] = [];
  const add = (label: string, value: unknown) => {
    if (typeof value === "boolean") fields.push({ label, value: value ? "Yes" : "No" });
    if (typeof value === "number" && Number.isFinite(value)) fields.push({ label, value: String(value) });
    if (typeof value === "string" && value) fields.push({ label, value });
  };
  const product = record(input.product);
  const price = record(product.price ?? input.price);
  const filters = record(input.parameters);
  add("Name", product.name); add("Description", product.name ? product.description || "—" : undefined);
  if (typeof price.amount === "number" && typeof price.currency === "string" && /^[a-z]{3}$/i.test(price.currency)) {
    const currency = price.currency.toUpperCase();
    const amount = formatStripeAmount(price.amount, currency, false, "code");
    add("Price", amount + (typeof price.interval === "string" ? ` / ${price.interval}` : ""));
  }
  add("Intent", input.intent); add("Resource", input.resource); add("Stripe API operation ID", input.operationId);
  add("Active", filters.active); add("Currency", filters.currency); add("Type", filters.type);
  add("Limit", filters.limit ?? input.limit); add("Expand", Array.isArray(filters.expand) ? filters.expand.join(", ") : undefined);
  add("Payment type", input.paymentType); add("Product ID", input.productId);
  add("Products", Array.isArray(input.products) ? input.products.map(value => record(value).name).join(", ") : undefined);
  add("Events", Array.isArray(input.events) ? input.events.join(", ") : undefined);
  add("Mode", input.mode);
  return readStripeDetailFields(fields);
}
const zeroDecimal = new Set("bif clp djf gnf jpy kmf krw mga pyg rwf ugx vnd vuv xaf xof xpf".split(" "));
export function formatStripeAmount(amount: number | null, currency: string, compact = false, display: "symbol" | "code" = "symbol") {
  if (amount === null || !/^[a-z]{3}$/i.test(currency)) return "—";
  const value = amount / (zeroDecimal.has(currency.toLowerCase()) ? 1 : 100);
  const options = compact ? { maximumFractionDigits: 0, minimumFractionDigits: 0 } : {};
  if (display === "code") {
    const digits = new Intl.NumberFormat(undefined, { style: "currency", currency }).resolvedOptions().minimumFractionDigits;
    return `${new Intl.NumberFormat(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)} ${currency.toUpperCase()}`;
  }
  return new Intl.NumberFormat(undefined, { style: "currency", currency, ...options }).format(value);
}
export type PaymentMode = "test" | "live";
export const stripeProjectPath = (projectId: string) => "/api/projects/" + encodeURIComponent(projectId) + "/payments";
export const stripeWorkspacePath = (workspaceId: string) => "/api/workspaces/" + encodeURIComponent(workspaceId) + "/stripe";
export const stripeChanged = "bump:stripe-connector-changed";
export const stripeSetupPrompt = "Set up Stripe Checkout for this project using the Stripe connector. Start in test mode; ask me for the product and price if I have not specified them. Use the secure connection card if needed and pause for approval cards. Check the linked account and look up existing prices before creating a product. Use the generated Checkout helper from both preview and the published app. Show the server's checkout message in an accessible status region. Keep an Open Stripe Checkout link while an order is open so buyers can retry a declined card in the same session. Fulfill only verified paid orders. Do not publish or enable live payments.";
export type StripeState = { enabled: boolean; canManage: boolean; configured: boolean; test: StripeConnectionState | null; live: StripeConnectionState | null };
export type StripeConnectionState = { accountId: string; chargesEnabled: boolean; webhook: boolean; liveEnabled: boolean; connectedAt?: string };
export type PaymentReport = {
  totals: { currency: string; gross: number; net: number | null }[];
  points: { date: string; paid: number; totals: PaymentReport["totals"] }[];
  subscriptions: number; customers: number; truncated: boolean;
  transactions: { id: string; product: string; email: string; amount: number; currency: string; status: string; date: string }[];
  adjustments: { id: string; amount: number; currency: string; status: string; reason: string; date: string }[];
  products: { id: string; name: string; description: string; active: boolean; taxCode: string; prices: { id: string; amount: number | null; currency: string; interval: string | null; active: boolean }[] }[];
};
