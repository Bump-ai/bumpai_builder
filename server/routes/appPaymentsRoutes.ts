import express from "express";
import rateLimit from "express-rate-limit";
import Project from "../models/ProjectMetadata.mongoose.js";
import { checkoutOrigin, checkoutReturn, checkCheckout, createCheckout, processStripeWebhook } from "../services/stripe-payments/checkout.js";
import { fail, objectId, stripeError, stripeMode } from "../services/stripe-payments/config.js";

const router = express.Router();
router.use(rateLimit({ windowMs: 60_000, limit: 120 }));
router.use((_req, res, next) => { res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY" }); next(); });
router.post("/:projectId/webhook/:mode", express.raw({ limit: "256kb", type: "application/json" }), async (req, res) => {
  try {
    const projectId = objectId.parse(req.params.projectId), mode = stripeMode.parse(req.params.mode);
    const signature = req.get("Stripe-Signature");
    if (!signature || !Buffer.isBuffer(req.body)) throw fail("Stripe signature and raw body are required.");
    await processStripeWebhook(projectId, mode, signature, req.body);
    res.json({ received: true });
  } catch (error) { const safe = stripeError(error); res.status(safe.statusCode).json({ error: safe.message }); }
});
const receiptMessages: Record<string, [string, string]> = {
  paid: ["Payment confirmed", "You can close this tab and return to the app."],
  canceled: ["Checkout canceled", "Return to the app to try again."],
  pending: ["Payment pending", "Return to the app to check when your payment is confirmed."],
  open: ["Payment not confirmed", "Return to the app to check your payment."],
  failed: ["Payment failed", "Return to the app to try again."],
  expired: ["Checkout expired", "Start another checkout from the app."],
};
router.get("/:projectId/return", async (req, res) => {
  let status = "unknown", test = false;
  try {
    const receipt = await checkoutReturn(objectId.parse(req.params.projectId), req.query);
    status = receipt.status;
    test = receipt.mode === "test";
  } catch { res.status(400); }
  const [title, description] = receiptMessages[status] ?? ["Payment not confirmed", "We could not verify this Checkout session. Return to the app to check your payment."];
  // The main app polls with a separate proof. The popup has no opener access.
  res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
    .type("html").send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>body{font:16px system-ui;background:#fafafa;color:#18181b;display:grid;place-items:center;min-height:80vh;margin:0;padding:1.5rem;text-align:center}main{max-width:30rem}h1{font-size:1.9rem}p{color:#52525b}</style><main>${test ? "<p>Test mode — no real charges</p>" : ""}<h1>${title}</h1><p>${description}</p></main></html>`);
});
router.all("/:projectId/:action", express.json({ limit: "4kb" }), async (req, res) => {
  try {
    const { action } = req.params;
    if (!["checkout", "status"].includes(action)) return res.sendStatus(404);
    const project = await Project.findOne({ _id: objectId.parse(req.params.projectId), status: { $ne: "deleted" } });
    if (!project) return res.sendStatus(404);
    const origin = await checkoutOrigin(project, req.get("Origin"));
    res.vary("Origin").set("Access-Control-Allow-Origin", origin);
    if (req.method === "OPTIONS") {
      return res.set({ "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "300" }).sendStatus(204);
    }
    if (req.method !== "POST") return res.sendStatus(405);
    res.json(action === "checkout" ? await createCheckout(project, origin, req.body) : await checkCheckout(project, req.body));
  } catch (error) { const safe = stripeError(error); res.status(safe.statusCode).json({ error: safe.message }); }
});
export default router;
