import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

test("Analytics shows the populated report and applies traffic and date filters", async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://builder.test/" });
  const keys = ["window", "document", "navigator", "fetch", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of ["window", "document", "navigator"]) Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const queries = [];
  let enabled = true;
  let built = false;
  let scans = 0;
  let ignored = [];
  let repairPrompt = "";
  const seoState = () => ({
    eligible: built, status: scans ? "complete" : "new", stale: false, partial: false,
    ...(scans ? { scannedAt: "2026-11-10T00:00:00.000Z" } : {}),
    findings: scans ? [{ id: "sitemap", impact: "low", title: "Add a sitemap", description: "Help crawlers discover pages." }] : [],
    ignored, pendingVerification: [], preview: { title: "Events", description: "Find events." },
  });
  globalThis.fetch = async (url, options) => {
    const target = new URL(url, "https://builder.test");
    if (target.pathname === "/api/auth/token") return Response.json({ token: "analytics-fixture-token" });
    if (target.pathname.endsWith("/seo")) return Response.json(seoState());
    if (target.pathname.endsWith("/seo/scan")) {
      assert.equal(JSON.parse(options.body).automatic, scans === 0);
      scans += 1;
      return Response.json(seoState());
    }
    if (target.pathname.endsWith("/seo/findings/sitemap")) {
      ignored = JSON.parse(options.body).ignored ? ["sitemap"] : [];
      return Response.json(seoState());
    }
    if (target.pathname.endsWith("/seo/repair")) {
      assert.deepEqual(JSON.parse(options.body).findings, ["sitemap"]);
      return Response.json({ prompt: "Add a public sitemap." });
    }
    if (target.pathname.endsWith("/seo/google")) return Response.json({ status: "connected", canManage: true,
      rows: [{ label: "events nearby", clicks: 2, impressions: 8, ctr: 0.25, position: 4 }],
      totals: { clicks: 2, impressions: 8, ctr: 0.25, position: 4 },
    });
    if (target.pathname.endsWith("/settings")) {
      assert.equal(options.method, "PATCH");
      enabled = JSON.parse(options.body).enabled;
      return Response.json({ enabled });
    }
    queries.push(target.searchParams);
    const totals = { visits: 1, views: 2, viewsPerVisit: 2, duration: 12, engagement: 100 };
    const series = [{ date: "2026-11-09T00:00:00.000Z", ...totals },
      { date: "2026-11-10T00:00:00.000Z", visits: 0, views: 0, viewsPerVisit: 0, duration: 0, engagement: 0 }];
    return Response.json({
      published: true, trackingEnabled: enabled, canManageTracking: true, active: 1,
      totals, channels: { all: 1, search: 0, social: 0, referral: 0, direct: 1 },
      series, channelSeries: { direct: series },
      searchSeries: { engine: [], assistant: [] },
      sources: [{ label: "Direct", count: 1 }], pages: [{ label: "/events", count: 2 }],
      countries: [{ label: "PK", count: 1 }], devices: [{ label: "Desktop", count: 1 }],
      browsers: [{ label: "Chrome", count: 1 }],
    });
  };
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { AnalyticsPanel } = await import("../src/components/builder/analytics/analytics-panel.tsx");
  const { clearBuilderAccessToken } = await import("../src/lib/api/authenticated-fetch.ts");
  const root = createRoot(document.getElementById("root"));
  const publish = { isPublished: true, visibility: "public", publishedUrl: "https://events.example/", customDomain: null };
  const button = name => [...document.querySelectorAll("button")].find(element => element.textContent.trim() === name);
  try {
    let publishOpened = false;
    await React.act(async () => root.render(React.createElement(AnalyticsPanel, {
      projectId: "analytics-fixture", publish: { ...publish, isPublished: false }, canPublish: true,
      onPublish: () => { publishOpened = true; },
    })));
    assert.match(document.body.textContent, /Publish your app to start tracking visits/);
    assert.equal(document.querySelector('[aria-label="Metric"]').disabled, true);
    assert.equal(document.querySelector('[aria-label="Visitor analytics settings"]'), null);
    assert.equal(queries.length, 0);
    await React.act(async () => button("Publish").click());
    assert.equal(publishOpened, true);
    await React.act(async () => root.render(React.createElement(AnalyticsPanel, { projectId: "analytics-fixture", publish, onAsk: () => {} })));
    assert.match(document.body.textContent, /1 current visit/);
    assert.ok(button("Get more visitors"));
    assert.equal(document.querySelector('[aria-label^="Ask Bump AI about"]'), null);
    const chart = document.querySelector('svg[role="img"]');
    const press = key => React.act(async () => chart.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true })));
    await press("ArrowRight");
    assert.match(document.querySelector('[role="tooltip"]').textContent, /Nov 9.*Overall1.*Direct1/);
    await press("ArrowRight");
    assert.match(document.querySelector('[role="tooltip"]').textContent, /Nov 10.*Overall0.*Direct0/);
    await press("Escape");
    assert.equal(document.querySelector('[role="tooltip"]'), null);
    assert.match(document.querySelector('[aria-label="Sources"]').textContent, /Direct/);
    assert.match(document.querySelector('[aria-label="Pages"]').textContent, /\/events/);
    assert.match(document.querySelector('[aria-label="Visitor profile"]').textContent, /Pakistan.*Desktop.*100\.0%/);
    await React.act(async () => button("Direct1").click());
    assert.equal(queries.at(-1).get("channel"), "direct");
    assert.equal(document.querySelector('[aria-label="Sources"]'), null);
    assert.equal(document.querySelector('[aria-label="Visitor profile"]'), null);
    assert.match(document.querySelector('[aria-label="Pages"]').textContent, /\/events/);
    await React.act(async () => {
      const range = document.querySelector('[aria-label="Date range"]');
      range.value = "30";
      range.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    assert.equal(queries.at(-1).get("range"), "30");
    await React.act(async () => button("Pause collection").click());
    assert.equal(enabled, false);
    assert.match(document.body.textContent, /Visitor analytics paused/);
    assert.match(document.querySelector('[aria-label="Pages"]').textContent, /\/events/);
    await React.act(async () => button("SEO & AEO0").click());
    assert.match(document.body.textContent, /Build your app once/);
    assert.equal(scans, 0);
    built = true;
    await React.act(async () => root.render(React.createElement(AnalyticsPanel, {
      projectId: "analytics-fixture", publish, built, buildRevision: 1, onFix: prompt => { repairPrompt = prompt; },
    })));
    assert.equal(scans, 1);
    assert.match(document.querySelector('[aria-label="Google searches"]').textContent, /events nearby/);
    assert.match(document.querySelector('[aria-label="Your SEO & AI search review"]').textContent, /Up to date.*Add a sitemap/);
    await React.act(async () => button("Ignore").click());
    assert.match(document.body.textContent, /Ignored findings \(1\)/);
    await React.act(async () => button("Restore").click());
    await React.act(async () => button("Try to fix all").click());
    assert.equal(repairPrompt, "Add a public sitemap.");
    await React.act(async () => button("Scan again").click());
    assert.equal(scans, 2);
  } finally {
    await React.act(async () => root.unmount());
    clearBuilderAccessToken();
    dom.window.close();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
