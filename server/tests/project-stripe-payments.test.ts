import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { canTakeLivePayments, orderUpdate } from "../services/stripe-payments/checkout.js";
import { productSpec } from "../services/stripe-payments/catalog.js";
import { mutatesProjectSource } from "../services/generationFinalization.js";
import { stripeToolNames } from "../tools/StripePaymentTools.js";
import type { StripeOrderRecord } from "../models/ProjectStripe.mongoose.js";

test("only a project's public published origin can use live checkout", () => {
  const project = { publishedUrl: "https://shop.example.test/", publishVisibility: "public" as const,
    customDomain: "www.example.test", customDomainStatus: "active" as const };
  assert.equal(canTakeLivePayments(project, "https://shop.example.test"), true);
  assert.equal(canTakeLivePayments(project, "https://www.example.test"), true);
  assert.equal(canTakeLivePayments(project, "https://proj-abcdef.preview.example.test"), false);
  assert.equal(canTakeLivePayments({ ...project, publishVisibility: "workspace" }, "https://shop.example.test"), false);
});

test("fulfillment rejects cross-project, mode, amount, and price substitution", () => {
  const order: StripeOrderRecord = {
    _id: randomUUID(), projectId: "a".repeat(24), mode: "test", accountId: "acct_fixture", priceId: "price_fixture",
    product: "Fixture", status: "open", proofHash: "unused", returnHash: "unused",
    sessionId: "cs_test_fixture", amount: 500, currency: "eur", createdAt: new Date(), updatedAt: new Date(),
  };
  const session = {
    id: order.sessionId!, mode: "payment" as const, livemode: false, status: "complete" as const, payment_status: "paid" as const,
    currency: "eur", amount_subtotal: 500, client_reference_id: order._id,
    metadata: { bump_project: order.projectId, bump_order: order._id },
    line_items: { has_more: false, data: [{ price: { id: order.priceId }, quantity: 1 }] },
  };
  assert.equal(orderUpdate(session, order)?.status, "paid");
  assert.equal(orderUpdate({ ...session, payment_status: "unpaid" }, order)?.status, "pending");
  assert.equal(orderUpdate({ ...session, payment_status: "unpaid" }, order, "checkout.session.async_payment_failed")?.status, "failed");
  for (const patch of [{ livemode: true }, { amount_subtotal: 1 }, { id: "cs_test_other" }, { metadata: { ...session.metadata, bump_project: "other" } }]) {
    assert.equal(orderUpdate({ ...session, ...patch }, order), null);
  }
  assert.equal(orderUpdate(session, { ...order, priceId: "price_other" }), null);
});

test("Stripe tool actions do not dirty app source or accept credential text in catalog input", () => {
  assert.ok(stripeToolNames.every(tool => !mutatesProjectSource(tool)));
  assert.equal(productSpec.safeParse({ name: "rk_test_" + "placeholder".repeat(3), price: { amount: 500, currency: "eur" } }).success, false);
});
