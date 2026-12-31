import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { analyticsScript, analyticsEventPath } from "../services/publishedAnalyticsTracker.mjs";
import { analyticsPage, classifyTraffic, trafficRange } from "../services/projectTraffic.js";

const { JSDOM } = createRequire(import.meta.url)("jsdom");

test("traffic attribution supports referrers and common source tags without keeping query strings", () => {
  assert.deepEqual(classifyTraffic("www.google.com.pk", "", false), { channel: "search", source: "google.com" });
  assert.deepEqual(classifyTraffic("news.example", "instagram", false), { channel: "social", source: "instagram.com" });
  assert.deepEqual(classifyTraffic("", "chatgpt", false), { channel: "search", source: "chatgpt.com" });
  assert.deepEqual(classifyTraffic("", "chatgpt.com", false), { channel: "search", source: "chatgpt.com" });
  assert.deepEqual(classifyTraffic("", "copilot.microsoft.com", false), { channel: "search", source: "copilot.microsoft.com" });
  assert.deepEqual(classifyTraffic("", "grok.com", false), { channel: "search", source: "grok.com" });
  assert.deepEqual(classifyTraffic("", "grok", false), { channel: "search", source: "grok.com" });
  assert.deepEqual(classifyTraffic("", "meta.ai", false), { channel: "search", source: "meta.ai" });
  assert.deepEqual(classifyTraffic("www.meta.ai", "", false), { channel: "search", source: "meta.ai" });
  assert.deepEqual(classifyTraffic("www.facebook.com", "", false), { channel: "social", source: "facebook.com" });
  for (const [referrer, source] of [
    ["lm.facebook.com", "facebook.com"], ["fb.com", "facebook.com"], ["t.co", "x.com"],
    ["mobile.twitter.com", "x.com"], ["lnkd.in", "linkedin.com"], ["youtu.be", "youtube.com"],
    ["youtube-nocookie.com", "youtube.com"], ["old.reddit.com", "reddit.com"], ["redd.it", "reddit.com"],
  ]) assert.deepEqual(classifyTraffic(referrer, "", false), { channel: "social", source });
  assert.deepEqual(classifyTraffic("", "x.com", false), { channel: "social", source: "x.com" });
  assert.deepEqual(classifyTraffic("", "reddit", false), { channel: "social", source: "reddit.com" });
  assert.deepEqual(classifyTraffic("", "redd.it", false), { channel: "social", source: "reddit.com" });
  assert.deepEqual(classifyTraffic("t.co", "linkedin", false), { channel: "social", source: "linkedin.com" });
  assert.deepEqual(classifyTraffic("facebook.com", "chatgpt.com", false), { channel: "search", source: "chatgpt.com" });
  assert.deepEqual(classifyTraffic("gist.github.com", "", false), { channel: "referral", source: "github.com" });
  assert.deepEqual(classifyTraffic("", "github", false), { channel: "referral", source: "github.com" });
  assert.deepEqual(classifyTraffic("facebook.com.example.test", "", false), { channel: "referral", source: "facebook.com.example.test" });
  assert.deepEqual(classifyTraffic("www.bing.com", "", false), { channel: "search", source: "bing.com" });
  assert.deepEqual(classifyTraffic("yandex.ru", "", false), { channel: "search", source: "yandex.ru" });
  assert.deepEqual(classifyTraffic("unrelated.example", "", false), { channel: "referral", source: "unrelated.example" });
  assert.deepEqual(classifyTraffic("", "", false), { channel: "direct", source: "Direct" });
  assert.equal(analyticsPage("/about?token=secret#header"), "/about");
  assert.equal(analyticsPage("/invite/private-token"), "/invite/:id");
  assert.equal(analyticsPage("/users/alex@example.test"), "/users/:id");
  assert.equal(analyticsPage("/events/bdcf9e1a-60f9-4d16-8a88-bf47e9c6fabc"), "/events/:id");
});

test("date ranges follow UTC day boundaries and constrain custom reports to retention", () => {
  const now = new Date("2026-11-10T04:23:12.100Z");
  const rolling = trafficRange({ range: "24h" }, now)!;
  assert.equal(rolling.until.getTime() - rolling.from.getTime(), 86_400_000);
  assert.equal(rolling.unit, "hour");
  const custom = trafficRange({ range: "custom", from: "2026-11-03", to: "2026-11-04" }, now)!;
  assert.equal(custom.from.toISOString(), "2026-11-03T00:00:00.000Z");
  assert.equal(custom.until.toISOString(), "2026-11-05T00:00:00.000Z");
  assert.equal(trafficRange({ range: "custom", from: "2026-11-02", to: "2026-11-31" }, now), null);
  assert.equal(trafficRange({ range: "custom", from: "2026-08-01", to: "2026-11-04" }, now), null);
});

type ViewEvent = { id: string; session: string; page: string; referrer: string; seconds: number; sourceTag: string; social: boolean };

function openTracker(optOut = false) {
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    url: "https://published.example/?utm_source=instagram&utm_medium=organic_social&private=omit",
    referrer: "https://social.example/private?secret=omit", runScripts: "outside-only", pretendToBeVisual: true,
  });
  const events: ViewEvent[] = [];
  const window: Window & typeof globalThis = dom.window;
  Object.defineProperty(window.navigator, "globalPrivacyControl", { value: optOut });
  window.fetch = async (input, options) => {
    assert.equal(input, analyticsEventPath);
    assert.equal(options?.method, "POST");
    assert.equal(options?.credentials, "omit");
    events.push(JSON.parse(String(options?.body)));
    return new Response(null, { status: 204 });
  };
  window.eval(analyticsScript);
  return { window, events };
}

test("a load starts a visit and client navigation adds page views without cookies or browser storage", () => {
  const first = openTracker();
  const reload = openTracker();
  const optedOut = openTracker(true);
  try {
    first.window.history.pushState({}, "", "/events?secret=omit");
    first.window.history.replaceState({}, "", "/events?sort=recent");
    first.window.history.pushState({}, "", "/#/about?secret=omit");
    assert.deepEqual(first.events.map(event => event.page), ["/", "/events", "/about"]);
    assert.equal(new Set(first.events.map(event => event.id)).size, 3);
    assert.equal(new Set(first.events.map(event => event.session)).size, 1);
    assert.equal(first.events[0].referrer, "social.example");
    assert.equal(first.events[0].sourceTag, "instagram");
    assert.equal(first.events[0].social, true);
    assert.notEqual(reload.events[0].session, first.events[0].session);
    assert.equal(first.window.document.cookie, "");
    assert.equal(first.window.localStorage.length, 0);
    assert.equal(first.window.sessionStorage.length, 0);
    assert.equal(optedOut.events.length, 0);
  } finally {
    first.window.close();
    reload.window.close();
    optedOut.window.close();
  }
});
