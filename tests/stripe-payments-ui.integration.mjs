import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

async function withBrowser(run) {
  const dom = new JSDOM('<div id="root"></div>');
  const globals = {
    window: dom.window,
    document: dom.window.document,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const original = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.getElementById("root"));
  try { await run(React, root); }
  finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of Object.entries(original)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("Payments charts follow the pointer and show exact daily amounts and counts", () => withBrowser(async (React, root) => {
  const { StripeReportDashboard } = await import("../src/components/builder/stripe-payments-panel.tsx");
  const amount = { currency: "eur", gross: 1000, net: 926 };
  const report = {
    totals: [amount],
    points: [
      { date: "2026-11-12", paid: 0, totals: [] },
      { date: "2026-11-13", paid: 2, totals: [amount] },
    ],
    customers: 0, subscriptions: 0, truncated: false, adjustments: [], transactions: [], products: [],
  };
  const tooltip = () => document.querySelector('[role="tooltip"]');
  const move = (chart, x, y) => React.act(async () => {
    chart.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true, clientX: x, clientY: y }));
  });
  await React.act(async () => root.render(React.createElement(StripeReportDashboard, { report, days: "7", onDays() {} })));
  const [revenue, paid] = document.querySelectorAll('svg[role="img"]');
  for (const chart of [revenue, paid]) chart.getBoundingClientRect = () => ({ left: 0, top: 0, width: 790, height: 250 });
  await move(revenue, 105, 120);
  assert.match(tooltip().textContent, /2026-11-12.*€0\.00/);
  const firstLeft = Number.parseFloat(tooltip().style.left);
  await move(revenue, 130, 120);
  assert.equal(Number.parseFloat(tooltip().style.left), firstLeft + 25);
  await move(revenue, 760, 95);
  assert.match(tooltip().textContent, /2026-11-13.*€9\.26/);
  assert.ok(Number.parseFloat(tooltip().style.left) < 760);
  await React.act(async () => revenue.dispatchEvent(new window.MouseEvent("pointerout", { bubbles: true })));
  assert.equal(tooltip(), null);
  await move(paid, 760, 95);
  assert.match(tooltip().textContent, /2026-11-13.*2$/);
  const keyboard = key => React.act(async () => paid.parentElement.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true })));
  await keyboard("Home");
  assert.match(tooltip().textContent, /2026-11-12.*0$/);
  await keyboard("Escape");
  assert.equal(tooltip(), null);
}));

test("a denied webhook read ends the loading state and its retry loads the editor", () => withBrowser(async (React, root) => {
  const { apiClient } = await import("../src/lib/api/client.ts");
  const { StripePaymentsPanel } = await import("../src/components/builder/stripe-payments-panel.tsx");
  const get = apiClient.get;
  const state = { enabled: true, configured: true, canManage: true, test: { accountId: "acct_fixture", liveEnabled: false }, live: null };
  let reads = 0;
  apiClient.get = async path => {
    if (path.includes("/webhook?")) {
      if (++reads === 1) throw new Error("The connected Stripe key needs Webhook Endpoints read permission.");
      return { url: "https://app.example/webhook", events: [], active: true, verified: true };
    }
    if (path.includes("/report?")) return { totals: [], points: [], customers: 0, subscriptions: 0, transactions: [], adjustments: [], products: [] };
    return state;
  };
  const button = label => [...document.querySelectorAll("button")].find(item => item.getAttribute("aria-label") === label || item.textContent === label);
  const click = label => React.act(async () => button(label).click());
  try {
    await React.act(async () => root.render(React.createElement(StripePaymentsPanel, { projectId: "stripe-test" })));
    await click("Payment options");
    await click("Edit webhook");
    assert.match(document.querySelector('[role="alert"]').textContent, /Webhook Endpoints read permission/);
    assert.doesNotMatch(document.body.textContent, /Loading webhook/);
    assert.equal(button("Save webhook").disabled, true);
    await click("Retry webhook");
    assert.equal(document.querySelector('[role="alert"]'), null);
    assert.equal(button("Save webhook").disabled, false);
    assert.match(document.body.textContent, /Signed events received/);
    assert.equal(reads, 2);
  } finally { apiClient.get = get; }
}));

test("the saved Stripe product card is permanently visible while its catalog call can expand", () => withBrowser(async (React, root) => {
  const { RunDetailsPanel } = await import("../src/components/builder/chat/run-details-panel.tsx");
  const { TooltipProvider } = await import("../src/components/ui/tooltip.tsx");
  const timestamp = "2026-11-14T10:00:00.000Z";
  const messages = [
    { label: "Stripe api read", detail: { kind: "stripe", text: "", state: "succeeded", fields: [{ label: "Stripe API operation ID", value: "GetPrices" }] } },
    { label: "Created Stripe product and price", detail: { kind: "stripe", text: "", state: "succeeded", presentation: "product", fields: [
      { label: "Name", value: "Demo Digital Download" }, { label: "Description", value: "A local test product" }, { label: "Price", value: "5.00 EUR" },
    ] } },
  ].map(({ label, detail }, index) => ({ id: `activity-${index}`, sender: "ai", kind: "activity", timestamp, requestId: "stripe-test", activity: { label, status: "completed", timelineDetail: detail } }));
  await React.act(async () => root.render(React.createElement(TooltipProvider, null,
    React.createElement(RunDetailsPanel, { requestId: "stripe-test", projectId: "fixture", messages, running: true, savedRun: false, headerTarget: null, onBack() {} }))));
  const product = document.querySelector('section[aria-label="Created Stripe product and price"]');
  assert.deepEqual([...product.querySelectorAll("dd")].map(item => item.textContent), ["Demo Digital Download", "A local test product", "5.00 EUR"]);
  assert.equal(product.querySelector("button"), null);
  const read = document.querySelector('button[aria-label="Stripe api read"]');
  assert.equal(read.getAttribute("aria-expanded"), "false");
  assert.doesNotMatch(document.body.textContent, /GetPrices/);
  await React.act(async () => read.click());
  assert.match(document.body.textContent, /GetPrices/);
}));
