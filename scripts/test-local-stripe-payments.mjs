// Real local MongoDB + HTTP routes, isolated Stripe HTTP fixture. No Stripe account is used.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import express from "express";
import mongoose from "mongoose";
import Stripe from "stripe";
import { AIMessage, ToolMessage } from "@langchain/core/messages";
import { localEnvironment } from "./local-env.mjs";

const env = localEnvironment();
const database = "bump_stripe_test_" + randomBytes(6).toString("hex");
Object.assign(process.env, env, { NODE_ENV: "test", REDIS_URI: "", BUMP_DATABASE_ROLE_SECRET: randomBytes(32).toString("hex") });
const { default: Project } = await import("../server/models/ProjectMetadata.mongoose.ts");
const { default: Workspace } = await import("../server/models/Workspace.mongoose.ts");
const { default: WorkspaceMember } = await import("../server/models/WorkspaceMember.mongoose.ts");
const { ConnectorLinkRequestModel } = await import("../server/models/ConnectorLinkRequest.mongoose.ts");
const { ProjectStripe, ProjectStripeOrder } = await import("../server/models/ProjectStripe.mongoose.ts");
const { default: publicPayments } = await import("../server/routes/appPaymentsRoutes.ts");
const { projectStripeRoutes, workspaceStripeRoutes } = await import("../server/routes/projectStripeRoutes.ts");
const { createProduct, createPrice } = await import("../server/services/stripe-payments/catalog.ts");
const { stripeBrowserSource } = await import("../server/services/stripe-payments/browser.ts");
const { createStripePaymentTools, stripeToolInput } = await import("../server/tools/StripePaymentTools.ts");
const { EnhancedToolManager } = await import("../server/tools/EnhancedToolManager.ts");
const { EnhancedLangGraphService } = await import("../server/services/EnhancedLangGraphService.ts");
const { seal, stripeConnection } = await import("../server/services/stripe-payments/config.ts");
const { AgentAction, writeAgentPermissions, requestAgentApproval, agentActionDecision, claimAgentAction, completedStripeAccountLookup } = await import("../server/services/agentPermissions.ts");
await mongoose.connect("mongodb://127.0.0.1:" + env.BUMP_LOCAL_MONGO_PORT + "/?directConnection=true", { dbName: database, serverSelectionTimeoutMS: 4000 });

const projectId = new mongoose.Types.ObjectId().toString();
const workspaceId = new mongoose.Types.ObjectId().toString();
const owner = "local|stripe-fixture";
const account = "acct_BumpLocalFixture";
const key = "rk_test_" + "fixture".repeat(4);
const secret = "whsec_" + "fixture".repeat(4);
const browser = process.argv.includes("--browser");
let preview = "http://preview-" + projectId + ".bump.localhost:" + env.BUMP_LOCAL_CONTENT_PORT;
let published;
const product = { id: "prod_localfixture", object: "product", name: "Demo Digital Download", description: "Local Stripe HTTP fixture", active: true, livemode: false, metadata: { bump_project: projectId }, default_price: "price_localfixture" };
const price = { id: product.default_price, object: "price", currency: "eur", unit_amount: 500, active: true, livemode: false, billing_scheme: "per_unit", product };
const sessions = new Map();
const calls = [];
const app = express();
if (browser) {
  // Run a real cross-origin iframe using the same sandbox flags as Bump Preview.
  app.get("/fixture", (_req, res) => res.type("html").send(`<title>Bump AI — preview checkout fixture</title><body style="font:16px system-ui;background:#202020;color:#fff;padding:24px"><h1>Unpublished preview</h1><iframe title="App preview" src="${preview}/store" sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals" style="width:100%;height:440px;border:0;border-radius:12px"></iframe></body>`));
  app.get("/store", (_req, res) => res.type("html").send(`<title>Demo Digital Download</title><body style="font:16px system-ui;padding:40px;background:#fff"><p>Test mode — no real charges</p><h1>Demo Digital Download</h1><p>€5.00 EUR</p><button id="buy">Buy test product</button><p role="status" id="status"></p><a id="fallback" target="_blank" rel="noopener" hidden>Open Stripe Checkout</a><script type="module">
  import {beginCheckout, checkoutStatus} from "/helper.js";
  const button = document.querySelector("#buy"), status = document.querySelector("#status"), fallback = document.querySelector("#fallback");
  button.onclick = async () => { button.disabled = true; status.textContent = "Opening test checkout…";
    try { const ref = await beginCheckout("price_localfixture"); status.textContent = "Payment not confirmed.";
      fallback.href = ref.url; fallback.hidden = false;
      const check = async () => { try { const row = await checkoutStatus(ref); status.textContent = row.message; fallback.hidden = row.status !== "open"; if (!["open", "pending"].includes(row.status)) { clearInterval(timer); button.disabled = false; } } catch (e) { status.textContent = e.message; } };
      const timer = setInterval(check, 1200);
      void check();
    } catch (e) { status.textContent = e.message; button.disabled = false; }
  };</script></body>`));
  app.get("/helper.js", (_req, res) => {
    // Redirect ONLY the fixture’s hosted page to its local synthetic Checkout UI.
    const helper = stripeBrowserSource(base, projectId).replace("popup.location.replace(url.href)", "popup.location.replace(base.split(\x27/api/app-payments/\x27)[0] + \x27/mock-checkout/\x27 + url.pathname.split(\x27/\x27).pop())");
    res.type("application/javascript").send(helper);
  });
  app.get("/mock-checkout/:session", (req, res) => {
    const row = sessions.get(req.params.session);
    if (!row) return res.sendStatus(404);
    res.type("html").send(`<title>Local hosted checkout fixture</title><main style="font:16px system-ui;padding:32px"><h1>Test Checkout fixture</h1><p>Demo Digital Download · €5.00 EUR</p>${row.declined ? '<p role="alert">Your card was declined. Try another card.</p>' : ''}<form method="post"><button name="decision" value="decline">Simulate declined card</button><button name="decision" value="pay">Simulate successful payment</button><button name="decision" value="cancel">Cancel checkout</button></form></main>`);
  });
  app.post("/mock-checkout/:session", express.urlencoded({ extended: false }), (req, res) => {
    const row = sessions.get(req.params.session);
    if (!row) return res.sendStatus(404);
    if (req.body.decision === "cancel") return res.redirect(303, row.cancel_url);
    if (req.body.decision === "decline") { row.declined = true; return res.redirect(303, req.path); }
    row.status = "complete"; row.payment_status = "paid";
    res.redirect(303, row.success_url.replace("{CHECKOUT_SESSION_ID}", row.id));
  });
}
app.use("/api/app-payments", publicPayments);
app.use(express.json());
app.use("/project", (req, _res, next) => {
  req.project = { _id: projectId, workspaceId };
  req.userId = owner;
  req.userProjectRole = req.get("X-Fixture-Role") || "owner";
  next();
}, projectStripeRoutes);
app.use("/workspace/:workspaceId", (req, _res, next) => { req.userId = owner; next(); }, workspaceStripeRoutes);
const api = app.listen(0, "127.0.0.1");
await once(api, "listening");
const base = "http://127.0.0.1:" + api.address().port;
process.env.BUMP_LOCAL_APP_ORIGIN = base;
if (browser) {
  process.env.BUMP_LOCAL_CONTENT_ORIGIN = base;
  preview = "http://preview-" + projectId + ".bump.localhost:" + api.address().port;
  published = "http://stripe-published.bump.localhost:" + api.address().port;
}
const upstream = express();
let webhookAllowed = false;
let checkoutWriteAllowed = true;
const stripeDenied = res => res.status(403).json({ error: { type: "invalid_request_error", message: "Secret provider response" } });
upstream.use(express.urlencoded({ extended: true }));
upstream.use((req, res, next) => {
  assert.equal(req.get("Authorization"), "Bearer " + key);
  calls.push({ path: req.path, method: req.method, body: req.body, idempotency: req.get("Idempotency-Key") });
  next();
});
upstream.get("/v1/account", (_req, res) => res.json({ id: account, object: "account", charges_enabled: true }));
upstream.get("/v1/webhook_endpoints/we_fixture", (_req, res) => webhookAllowed ? res.json({ id: "we_fixture", status: "enabled", enabled_events: [] }) : stripeDenied(res));
upstream.delete("/v1/webhook_endpoints/we_fixture", (_req, res) => res.json({ id: "we_fixture", object: "webhook_endpoint", deleted: true }));
upstream.post("/v1/products", (_req, res) => res.json(product));
upstream.post("/v1/prices", (_req, res) => res.json(price));
upstream.get("/v1/prices/:id", (_req, res) => res.json(price));
upstream.get("/v1/products/search", (_req, res) => res.json({ object: "search_result", data: [product, { ...product, id: "prod_unrelated", metadata: {} }], has_more: false }));
upstream.get("/v1/products/:id", (_req, res) => res.json(product));
upstream.get("/v1/prices", (req, res) => {
  assert.equal(req.query.product, product.id);
  res.json({ object: "list", data: [price], has_more: false });
});
upstream.get("/v1/subscriptions/search", (_req, res) => res.json({ object: "search_result", data: [], has_more: false }));
upstream.get("/v1/payment_intents/search", (_req, res) => res.json({ object: "search_result", has_more: false,
  data: [...sessions.values()].filter(row => row.payment_status === "paid").map(row => ({
    id: row.payment_intent, livemode: false, metadata: row.metadata, amount: 500, amount_received: 500, currency: "eur", status: "succeeded", created: Math.floor(Date.now()/1000),
    latest_charge: { id: "ch_fixture", billing_details: { email: "test@example.com" }, balance_transaction: { net: 459, currency: "eur" } },
  })) }));
upstream.post("/v1/checkout/sessions", (req, res) => {
  if (!checkoutWriteAllowed) return stripeDenied(res);
  const id = "cs_test_fixture" + (sessions.size + 1);
  const { metadata, client_reference_id, success_url, cancel_url } = req.body;
  const row = { id, object: "checkout.session", metadata, client_reference_id, success_url, cancel_url, livemode: false,
    mode: "payment", amount_subtotal: 500, currency: "eur", status: "open", payment_status: "unpaid",
    line_items: { data: [{ price, quantity: 1 }], has_more: false },
    payment_intent: "pi_fixture" + (sessions.size + 1), url: "https://checkout.stripe.com/c/pay/" + id };
  sessions.set(id, row); res.json(row);
});
upstream.get("/v1/checkout/sessions/:id", (req, res) => res.json(sessions.get(req.params.id)));
const stripeServer = upstream.listen(0, "127.0.0.1");
await once(stripeServer, "listening");
const stripeRequest = https.request;
https.request = function (options, ...rest) {
  if (options.host !== "api.stripe.com") throw new Error("Unexpected HTTPS destination in isolated Stripe test");
  return http.request({ ...options, host: "127.0.0.1", port: stripeServer.address().port, agent: false }, ...rest);
};
const request = (path, method = "GET", body, headers = {}) => fetch(base + path, {
  method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
async function json(path, method = "GET", body, headers, expected = 200) {
  const response = await request(path, method, body, headers);
  const payload = await response.json();
  assert.equal(response.status, expected, JSON.stringify(payload));
  return payload;
}
const runtime = "/api/app-payments/" + projectId;
const originHeader = { Origin: preview };
try {
  await Workspace.create({ _id: workspaceId, name: "Stripe fixture", handle: "stripe-fixture" });
  await WorkspaceMember.create({ workspaceId, userId: owner, role: "owner" });
  const project = await Project.create({ _id: projectId, workspaceId, userId: owner, creatorId: owner, name: "Stripe fixture",
    projectPath: "stripe-fixture-" + projectId, aiProjectId: new mongoose.Types.ObjectId(),
    ...(published ? { publishedUrl: published, publishVisibility: "public" } : {}) });
  const builder = async (prompt, id = randomUUID()) => {
    const tools = new EnhancedToolManager(`project-${project.aiProjectId}`, async () => {}, async () => {}, () => null, "stripe-fixture", undefined, undefined, owner);
    await tools.initialize();
    tools.baseToolManager.setCreatorRequest(prompt, new AbortController(), id);
    return tools;
  };
  const resume = async (request, nextCall) => {
    const { id } = request.connectorRequest;
    await agentActionDecision(project, owner, id, "approve");
    const prompt = `Resume approved Builder action ${id}.`;
    const tools = await builder(prompt);
    const graph = new EnhancedLangGraphService("local-fixture", tools);
    let modelCalls = 0;
    graph.toolModel = {
      bindTools() { return this; },
      async invoke(messages) {
        modelCalls++;
        const result = messages.at(-1);
        assert.ok(result instanceof ToolMessage);
        assert.equal(result.name, "resume_approved_action");
        return nextCall ? new AIMessage({ content: "", tool_calls: [nextCall] }) : new AIMessage("Approved action completed.");
      },
    };
    const outputs = [];
    for await (const chunk of graph.streamEnhancedResponse(prompt)) {
      if (chunk.type === "tool_response") outputs.push(JSON.parse(chunk.content));
    }
    return { manager: tools.baseToolManager, output: outputs[0], next: outputs[1], modelCalls };
  };
  assert.equal((await json("/project")).test, null);
  await json("/project/connection", "POST", { key, mode: "test" }, { "X-Fixture-Role": "editor" }, 403);
  await json("/project/connection", "POST", { key, mode: "live" }, {}, 400);
  const onboarding = await builder("Enable Stripe in this unconnected project.");
  const enableRequest = await onboarding.baseToolManager.executeTool("enable_stripe", {});
  assert.equal(enableRequest.connectorRequest.name, "Enable Stripe");
  const approvalId = enableRequest.connectorRequest.id;
  assert.deepEqual((await agentActionDecision(project, owner, approvalId)).details, {});
  const enabled = await resume(enableRequest);
  assert.equal(enabled.modelCalls, 0);
  assert.equal(enabled.output.status, "awaiting_user");
  assert.equal(enabled.output.connectorRequest.kind, "link");
  assert.equal(enabled.output.connectorRequest.connector, "stripe");
  assert.equal((await agentActionDecision(project, owner, approvalId)).status, "completed");
  const olderRequest = await onboarding.baseToolManager.executeTool("enable_stripe", {});
  await AgentAction.updateOne({ _id: olderRequest.connectorRequest.id }, { $unset: { input: "" } });
  const olderResume = await resume(olderRequest);
  assert.equal(olderResume.modelCalls, 0);
  assert.equal(olderResume.output.connectorRequest.connector, "stripe");
  const requestId = enabled.output.connectorRequest.id;
  const state = await json("/project/connection", "POST", { key, mode: "test", requestId });
  assert.equal((await ConnectorLinkRequestModel.findById(requestId)).status, "linked");
  await json("/project/connection", "POST", { key, mode: "test", requestId }, {}, 404);
  assert.equal(state.test.accountId, account);
  assert.match(state.test.connectedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(!JSON.stringify(state).includes(key));
  assert.ok(!(await ProjectStripe.findOne({ projectId }).lean()).key);
  const encrypted = await ProjectStripe.findOne({ projectId }).select("+key").lean();
  assert.notEqual(encrypted.key.ciphertext, key);
  await writeAgentPermissions(workspaceId, owner, { stripeCreateProduct: "deny" });
  const card = await requestAgentApproval(project, owner, "stripe_create_product", { mode: "test" }, "stripeCreateProduct");
  await assert.rejects(agentActionDecision(project, owner, card.connectorRequest.id, "approve"), /not available/);
  await writeAgentPermissions(workspaceId, owner, { stripeCreateProduct: "ask" });
  assert.equal((await agentActionDecision(project, owner, card.connectorRequest.id, "approve")).status, "approved");
  const action = await claimAgentAction(project, owner, card.connectorRequest.id);
  assert.equal(action.tool, "stripe_create_product");
  await action.finish(true);
  await assert.rejects(claimAgentAction(project, owner, card.connectorRequest.id), /not available/);
  const continuationId = randomUUID();
  const accountCard = await requestAgentApproval(project, owner, "stripe_get_account_info", { mode: "test" }, "stripeGetAccountInfo", continuationId);
  assert.equal(accountCard.connectorRequest.name, "Get stripe account info");
  assert.equal(await completedStripeAccountLookup(project, owner, continuationId), undefined);
  await agentActionDecision(project, owner, accountCard.connectorRequest.id, "approve");
  const accountApproval = await claimAgentAction(project, owner, accountCard.connectorRequest.id);
  const tools = createStripePaymentTools(`project-${project.aiProjectId}`, owner);
  const run = (name, input) => tools.find(tool => tool.name === name).execute(input);
  assert.deepEqual(await run(accountApproval.tool, accountApproval.input), { success: true, mode: "test", accountId: account, chargesEnabled: true });
  assert.equal(accountApproval.continuationId, continuationId);
  await accountApproval.finish(true, { mode: "test", revision: encrypted.revision, accountId: account, chargesEnabled: true });
  assert.equal((await completedStripeAccountLookup(project, owner, continuationId)).reused, true);
  assert.equal(await completedStripeAccountLookup(project, owner, randomUUID()), undefined);
  assert.equal(await completedStripeAccountLookup(project, "local|other-user", continuationId), undefined);
  await ProjectStripe.updateOne({ projectId, mode: "test" }, { $set: { revision: randomUUID() } });
  assert.equal(await completedStripeAccountLookup(project, owner, continuationId), undefined);
  await ProjectStripe.updateOne({ projectId, mode: "test" }, { $set: { revision: encrypted.revision } });
  assert.deepEqual((await run("stripe_api_search", { intent: "list", resource: "products and prices" })).operations.map(operation => operation.operationId), ["GetPrices", "GetProducts"]);
  assert.ok((await run("stripe_api_details", { operationId: "GetPrices" })).parameters.includes("expand"));
  const query = { operationId: "GetPrices", parameters: { active: true, currency: "eur", limit: 100, type: "one_time", expand: ["data.product"] } };
  const catalog = await run("stripe_api_read", query);
  assert.deepEqual(catalog.prices.map(row => [row.id, row.product.id]), [[price.id, product.id]]);
  assert.deepEqual((await run("stripe_api_read", { operationId: "GetProducts" })).products.map(row => row.id), [product.id]);
  assert.throws(() => stripeToolInput("stripe_api_read", { operationId: "GetCustomers" }));
  assert.throws(() => stripeToolInput("stripe_api_read", { ...query, parameters: { ...query.parameters, product: "prod_unrelated" } }));
  const readApproval = await requestAgentApproval(project, owner, "stripe_api_read", stripeToolInput("stripe_api_read", query), "stripeApiRead", continuationId);
  assert.equal(readApproval.connectorRequest.name, "Stripe api read");
  await agentActionDecision(project, owner, readApproval.connectorRequest.id, "approve");
  const continuedRead = await claimAgentAction(project, owner, readApproval.connectorRequest.id);
  assert.equal(continuedRead.continuationId, continuationId);
  assert.equal((await completedStripeAccountLookup(project, owner, continuedRead.continuationId)).accountId, account);
  await continuedRead.finish(true);
  const start = await builder("Check the connected Stripe test account and catalog.");
  const accountRequest = await start.baseToolManager.executeTool("stripe_get_account_info", {});
  const accountResume = await resume(accountRequest, {
    id: "catalog-search", name: "stripe_api_search", args: { intent: "list", resource: "products and prices" },
  });
  assert.equal(accountResume.output.result.accountId, account);
  const searchRequest = accountResume.next;
  assert.equal(searchRequest.connectorRequest.name, "Stripe api search");
  const searchResume = await resume(searchRequest);
  assert.match(searchResume.output.continuation, /account lookup already completed/);
  const upstreamCalls = calls.filter(call => call.path === "/v1/account").length;
  const duplicate = await searchResume.manager.executeTool("stripe_get_account_info", {});
  assert.equal(duplicate.reused, true);
  assert.equal(calls.filter(call => call.path === "/v1/account").length, upstreamCalls);
  const nextRequest = await searchResume.manager.executeTool("stripe_api_details", { operationId: "GetPrices" });
  assert.equal(nextRequest.connectorRequest.name, "Stripe api details");
  const fresh = await builder("Check Stripe again as a separate request.");
  assert.equal((await fresh.baseToolManager.executeTool("stripe_get_account_info", {})).status, "awaiting_user");
  const { stripe } = await stripeConnection(projectId, "test");
  assert.equal((await createProduct(stripe, projectId, { name: product.name, price: { amount: 500, currency: "eur" } }, randomUUID())).priceId, price.id);
  assert.equal((await createPrice(stripe, projectId, product.id, { amount: 500, currency: "eur" }, randomUUID())).priceId, price.id);
  console.log("PASS project roles, encrypted key, separate approvals, scoped Stripe catalog reads and writes");

  const options = await request(runtime + "/checkout", "OPTIONS", undefined, originHeader);
  assert.equal(options.status, 204);
  assert.equal(options.headers.get("access-control-allow-origin"), preview);
  const ref = { orderId: randomUUID(), proof: randomBytes(32).toString("hex") };
  const input = { ...ref, priceId: price.id };
  await json(runtime + "/checkout", "POST", input, { Origin: "https://untrusted.example" }, 403);
  await json(runtime + "/checkout", "POST", { ...input, amount: 1 }, originHeader, 400);
  const checked = await json(runtime + "/checkout", "POST", input, originHeader);
  assert.equal(checked.mode, "test");
  assert.equal(checked.url, "https://checkout.stripe.com/c/pay/cs_test_fixture1");
  await json(runtime + "/checkout", "POST", input, originHeader);
  const writes = calls.filter(call => call.method === "POST" && call.path === "/v1/checkout/sessions");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.line_items[0].price, price.id);
  assert.equal(writes[0].body.payment_method_types, undefined);
  assert.equal(writes[0].idempotency, "bump:checkout:" + ref.orderId);
  const open = await json(runtime + "/status", "POST", ref, originHeader);
  assert.equal(open.status, "open");
  assert.match(open.message, /Payment not confirmed.*retry your card/);
  await json(runtime + "/status", "POST", { ...ref, proof: randomBytes(32).toString("hex") }, originHeader, 404);
  const session = sessions.get("cs_test_fixture1");
  const success = new URL(session.success_url.replace("{CHECKOUT_SESSION_ID}", session.id));
  assert.match(await (await fetch(success)).text(), /Payment not confirmed/);
  const invalid = new URL(success);
  invalid.searchParams.set("session_id", "cs_test_other");
  assert.equal((await fetch(invalid)).status, 400);
  console.log("PASS unpublished preview CORS, server-owned price, retry, and invalid receipt rejection");

  await ProjectStripe.updateOne({ projectId, mode: "test" }, { $set: { webhookSecret: seal(secret, projectId, "test", "webhook"), webhookId: "we_fixture" } });
  const webhookFailure = await json("/project/webhook?mode=test", "GET", undefined, {}, 422);
  assert.match(webhookFailure.error, /Webhook Endpoints read permission/);
  assert.doesNotMatch(webhookFailure.error, /Secret provider response/);
  webhookAllowed = true;
  assert.equal((await json("/project/webhook?mode=test")).active, true);
  const webhook = async (type, row, valid = true) => {
    const event = { id: "evt_fixture", type, livemode: false, data: { object: row } };
    const payload = JSON.stringify(event);
    const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: valid ? secret : "wrong-secret" });
    return request(runtime + "/webhook/test", "POST", event, { "Stripe-Signature": signature });
  };
  assert.equal((await webhook("checkout.session.completed", session, false)).status, 400);
  session.status = "complete";
  assert.equal((await webhook("checkout.session.completed", session)).status, 200);
  assert.equal((await ProjectStripeOrder.findById(ref.orderId)).status, "pending");
  session.payment_status = "paid";
  assert.equal((await webhook("checkout.session.async_payment_succeeded", session)).status, 200);
  assert.equal((await webhook("checkout.session.async_payment_succeeded", session)).status, 200);
  assert.equal((await json(runtime + "/status", "POST", ref, originHeader)).status, "paid");
  assert.match(await (await fetch(success)).text(), /Payment confirmed/);
  const cancelRef = { orderId: randomUUID(), proof: randomBytes(32).toString("hex") };
  await json(runtime + "/checkout", "POST", { ...cancelRef, priceId: price.id }, originHeader);
  assert.match(await (await fetch(sessions.get("cs_test_fixture2").cancel_url)).text(), /Checkout canceled/);
  assert.equal((await json(runtime + "/status", "POST", cancelRef, originHeader)).status, "canceled");
  checkoutWriteAllowed = false;
  const denied = await json(runtime + "/checkout", "POST", { ...input, orderId: randomUUID() }, originHeader, 422);
  assert.match(denied.error, /key or its permissions/);
  assert.doesNotMatch(denied.error, /Secret provider response/);
  checkoutWriteAllowed = true;
  const report = await json("/project/report?mode=test&days=30");
  assert.equal(report.points.length, 30);
  assert.deepEqual(report.totals, [{ currency: "eur", gross: 500, net: 459 }]);
  assert.equal(report.transactions[0].status, "Succeeded");
  assert.equal(report.products[0].id, product.id);
  await json("/workspace/" + workspaceId, "PATCH", { enabled: false });
  await json("/project/connection", "POST", { key, mode: "test" }, {}, 403);
  assert.equal((await json("/project/report?mode=test")).transactions[0].status, "Succeeded");
  await json(runtime + "/checkout", "POST", { ...input, orderId: randomUUID() }, originHeader);
  await json("/project/disconnect?mode=test", "POST", { confirmation: "disconnect" }, {}, 400);
  assert.ok((await json("/project")).test);
  if (!browser) {
    assert.equal((await json("/project/disconnect?mode=test", "POST", { confirmation: "DISCONNECT" })).disconnected, true);
    assert.equal((await json("/project")).test, null);
  }
  console.log("PASS signed events, cancellation, webhook permission error and recovery, denied checkout write, reporting and disconnect");
  if (browser) {
    await json("/workspace/" + workspaceId, "PATCH", { enabled: true });
    console.log("Preview browser fixture: " + base + "/fixture");
    console.log("Published browser fixture: " + published + "/store");
    const stop = new Promise(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
    await stop;
  }
} finally {
  https.request = stripeRequest;
  await Promise.all([new Promise(resolve => api.close(resolve)), new Promise(resolve => stripeServer.close(resolve))]);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
// ToolManager loads the Builder's periodic maintenance timers. The standalone
// fixture has finished its assertions and closed its HTTP and Mongo resources.
process.exit(0);
