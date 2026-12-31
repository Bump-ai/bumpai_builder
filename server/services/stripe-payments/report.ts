import Stripe from "stripe";
import { ProjectStripeOrder } from "../../models/ProjectStripe.mongoose.js";
import type { PaymentMode, PaymentReport } from "../../../src/lib/builder/stripe-payments.js";
import { projectCatalog } from "./catalog.js";

type Amount = PaymentReport["totals"][number];
function add(map: Map<string, Amount>, currency: string, gross: number, net: number | null) {
  const total = map.get(currency);
  map.set(currency, { currency, gross: (total?.gross ?? 0) + gross,
    net: net === null || total?.net === null ? null : (total?.net ?? 0) + net });
}
const listLimit = 500;
async function bounded<T>(iterable: AsyncIterable<T>) {
  const rows: T[] = [];
  for await (const row of iterable) {
    rows.push(row);
    if (rows.length > listLimit) break;
  }
  return rows;
}
export async function paymentReport(stripe: Stripe, projectId: string, accountId: string, mode: PaymentMode, days: number): Promise<PaymentReport> {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const first = new Date(today.getTime() - (days - 1) * 86_400_000);
  const date = (value: Date) => value.toISOString().slice(0, 10);
  const timestamps = { gte: Math.floor(first.getTime() / 1000) };
  const projectTag = `metadata['bump_project']:'${projectId}'`;
  const [orders, intents, catalog, subscriptions] = await Promise.all([
    ProjectStripeOrder.find({ projectId, mode, accountId, $or: [{ createdAt: { $gte: first } }, { paidAt: { $gte: first } }] })
      .sort({ createdAt: -1 }).limit(listLimit + 1).lean(),
    bounded(stripe.paymentIntents.search({ query: `${projectTag} AND created>=${timestamps.gte}`, limit: 100, expand: ["data.latest_charge.balance_transaction"] })),
    projectCatalog(stripe, projectId),
    bounded(stripe.subscriptions.search({ query: `${projectTag} AND status:'active'`, limit: 100 })),
  ]);
  const byIntent = new Map(orders.filter(row => row.paymentIntent).map(row => [row.paymentIntent, row]));
  const totals = new Map<string, Amount>();
  const chart = new Map(Array.from({ length: days }, (_, i) => [
    date(new Date(first.getTime() + i * 86_400_000)), { paid: 0, amounts: new Map<string, Amount>() },
  ]));
  const adjustments: PaymentReport["adjustments"] = [];
  const refunded: string[] = [];
  const transactions: PaymentReport["transactions"] = [];
  const customers = new Set<string>();
  const settled = new Set<string>();
  for (const intent of intents.slice(0, listLimit)) {
    if (intent.livemode !== (mode === "live") || intent.metadata.bump_project !== projectId) continue;
    const charge = typeof intent.latest_charge === "object" ? intent.latest_charge : null;
    const balance = typeof charge?.balance_transaction === "object" ? charge.balance_transaction : null;
    const order = byIntent.get(intent.id) ?? orders.find(row => row._id === intent.metadata.bump_order);
    const paid = intent.status === "succeeded", day = date(new Date((charge?.created ?? intent.created) * 1000));
    const point = chart.get(day);
    if (paid && point) {
      const net = balance?.currency === intent.currency ? balance.net - (order?.tax ?? 0) - (charge?.amount_refunded ?? 0) : null;
      add(totals, intent.currency, intent.amount_received, net);
      add(point.amounts, intent.currency, intent.amount_received, net);
      point.paid++;
      if (order) settled.add(order._id);
    }
    if (intent.customer) customers.add(typeof intent.customer === "string" ? intent.customer : intent.customer.id);
    if (charge?.amount_refunded) refunded.push(charge.id);
    transactions.push({ id: intent.id, product: order?.product || "Checkout", email: charge?.billing_details.email || order?.email || "",
      amount: paid ? intent.amount_received : intent.amount, currency: intent.currency, status: paid ? "Succeeded" :
        intent.status === "requires_payment_method" && intent.last_payment_error ? "Failed" : intent.status === "canceled" ? "Canceled" : "Pending", date: day });
    if (order) settled.add(order._id);
  }
  for (const order of orders.slice(0, listLimit)) {
    if (settled.has(order._id) || !["paid", "pending", "failed"].includes(order.status)) continue;
    const day = date(order.paidAt ?? order.createdAt), point = chart.get(day);
    if (!point) continue;
    const amount = order.amount + (order.tax || 0);
    if (order.status === "paid") {
      add(totals, order.currency, amount, null);
      add(point.amounts, order.currency, amount, null);
      point.paid++;
    }
    transactions.push({ id: order._id, product: order.product, email: order.email || "", amount,
      currency: order.currency, status: order.status === "paid" ? "Succeeded" : order.status === "failed" ? "Failed" : "Pending", date: day });
  }
  for (let i = 0; i < Math.min(30, refunded.length); i += 5) {
    const pages = await Promise.all(refunded.slice(i, Math.min(i + 5, 30)).map(charge => stripe.refunds.list({ charge, limit: 10, created: timestamps })));
    for (const page of pages) adjustments.push(...page.data.map(refund => ({
      id: refund.id, amount: refund.amount, currency: refund.currency,
      status: refund.status || "unknown", reason: refund.reason || "—", date: date(new Date(refund.created * 1000)),
    })));
  }
  for (const sub of subscriptions) if (sub.metadata.bump_project === projectId) customers.add(typeof sub.customer === "string" ? sub.customer : sub.customer.id);
  return { totals: [...totals.values()], points: [...chart].map(([date, { paid, amounts }]) => ({ date, paid, totals: [...amounts.values()] })),
    subscriptions: Math.min(subscriptions.length, listLimit), customers: customers.size, products: catalog.products,
    transactions: transactions.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 50),
    adjustments: adjustments.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 50),
    truncated: catalog.truncated || refunded.length > 30 || [orders, intents, subscriptions].some(rows => rows.length > listLimit) };
}
