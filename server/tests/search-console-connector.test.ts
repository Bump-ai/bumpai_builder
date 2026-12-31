import assert from "node:assert/strict";
import test from "node:test";
import { gatewayDetail, gatewayOperations, missingScopes } from "../services/seo/connector.js";
import { GOOGLE_SCOPES, readConnectorRequest } from "../../src/lib/builder/connectors.js";
import { readTimelineDetail } from "../../src/lib/builder/run-timeline.js";
import { connectorTimelineResult } from "../services/runTimeline.js";
import { streamWithAdvancedLangGraph } from "../ai-engine/StreamHandler.js";
import { normalizeHistory } from "../../src/lib/builder/wire-normalizer.js";
import { projectSearchFilter, searchConsoleInspectionUrl, searchConsoleQuery, effectiveSearchScopes, searchConsoleSiteConstraints, searchConsoleSetup } from "../services/seo/searchConsole.js";
import { readPublicSeoSitemap } from '../services/seo/projectReview.js';
import { withSearchConsoleBroker, useSearchConsoleBroker } from '../services/seo/broker.js';
import { ChatHistoryManager } from '../chat-history.js';
import { Session } from '../models.js';

const site = "https://connector.example.test/";
const connection = { _id: "c".repeat(24), name: "Owner’s Google Search Console" };
test('broker execution stays request-local and public sitemap reads cannot target arbitrary URLs', async t => {
  const previous = { CREDENTIAL_BROKER_ENABLED: process.env.CREDENTIAL_BROKER_ENABLED, PUBLISHED_DOMAIN: process.env.PUBLISHED_DOMAIN };
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  process.env.CREDENTIAL_BROKER_ENABLED = 'true';
  process.env.PUBLISHED_DOMAIN = 'devsites.example.com';
  assert.equal(useSearchConsoleBroker(), true);
  await withSearchConsoleBroker(async () => assert.equal(useSearchConsoleBroker(), false));
  assert.equal(useSearchConsoleBroker(), true);
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(url, 'https://fixture.devsites.example.com/sitemap.xml');
    assert.equal(init?.redirect, 'error');
    return new Response('<urlset><url><loc>https://custom.example/</loc></url></urlset>');
  });
  const project = { publishedSubdomain: 'fixture', publishedUrl: 'https://fixture.devsites.example.com', lastPublishedAt: new Date(), publishVisibility: 'public', customDomain: 'custom.example', customDomainStatus: 'active' } as any;
  assert.match((await readPublicSeoSitemap(project))!, /urlset/);
  assert.equal(await readPublicSeoSitemap({ ...project, publishedUrl: 'http://127.0.0.1/' }), undefined);
  assert.equal(await readPublicSeoSitemap({ ...project, publishedSubdomain: '../private' }), undefined);
  assert.equal(fetch.mock.callCount(), 1);
});
test("a manage grant can satisfy selected read access without retaining write permission", () => {
  const [read, manage, verification] = GOOGLE_SCOPES.map(item => item.id);
  assert.deepEqual(effectiveSearchScopes([manage, verification], [read]), [read]);
  assert.deepEqual(effectiveSearchScopes([read], [read, manage, verification]), [read]);
});
test("local publishing never suggests that Google can crawl a localhost project", async () => {
  for (const site of ["http://localhost:3102/", "http://focusflow.published.bump.localhost:3102/", "http://127.0.0.1/", "http://[::1]/"]) {
    assert.equal(searchConsoleSiteConstraints(site).canVerify, false);
    const project = { publishedUrl: site, lastPublishedAt: new Date(), publishVisibility: "public" } as any;
    await assert.rejects(searchConsoleSetup(project, "verify"), { code: "SEARCH_CONSOLE_PUBLIC_REQUIRED" });
    await assert.rejects(searchConsoleSetup(project, "sitemap"), { code: "SEARCH_CONSOLE_PUBLIC_REQUIRED" });
  }
  assert.equal(searchConsoleSiteConstraints("https://devbuilder.example.com/").canVerify, true);
});
test("agent search analysis accepts custom breakdowns and pagination but always applies the project origin filter", () => {
  const query = searchConsoleQuery(site, { startDate: "2026-10-01", endDate: "2026-10-31", dimensions: ["page", "device"], rowLimit: 50, startRow: 100, searchType: "image" }, new Date("2026-11-10"));
  assert.deepEqual(query.dimensions, ["page", "device"]);
  assert.equal(query.startRow, 100);
  assert.equal(query.type, "image");
  const filter = new RegExp(query.dimensionFilterGroups[0].filters[0].expression);
  assert.equal(filter.test(site + "events"), true);
  assert.equal(filter.test("https://other.example.test/"), false);
  for (const invalid of [{ rowLimit: 50000 }, { dimensions: ["query", "query"] }, { startDate: "2026-02-31" }, { endDate: "2099-01-01" }, { dimensionFilterGroups: [] }, { site: "https://other.test" }]) {
    assert.throws(() => searchConsoleQuery(site, invalid as any, new Date("2026-11-10")), { code: "SEARCH_CONSOLE_QUERY" });
  }
});

test("Search Console aggregates exact properties without a page filter and scopes domain properties", () => {
  assert.deepEqual(projectSearchFilter(site, site), []);
  const [group] = projectSearchFilter(site, "sc-domain:example.test");
  const filter = new RegExp(group.filters[0].expression);
  assert.equal(filter.test(site + "pricing"), true);
  assert.equal(filter.test("https://sibling.example.test/pricing"), false);
});
test("gateway operations distinguish a read POST from a write and require the right permissions", () => {
  assert.equal(gatewayOperations.search.method, "POST");
  assert.equal(gatewayOperations.search.write, false);
  assert.equal(gatewayOperations.inspect_url.write, false);
  assert.deepEqual(gatewayOperations.inspect_url.scopes, [GOOGLE_SCOPES[0].id]);
  assert.equal(gatewayOperations.verification_token.write, false);
  assert.equal(gatewayOperations.verify.write, true);
  assert.equal(gatewayOperations.submit_sitemap.write, true);
  assert.deepEqual(missingScopes([GOOGLE_SCOPES[0].id], gatewayOperations.verify.scopes), [GOOGLE_SCOPES[1].id, GOOGLE_SCOPES[2].id]);
  assert.deepEqual(missingScopes([GOOGLE_SCOPES[1].id], gatewayOperations.sites.scopes), []);
  assert.deepEqual(missingScopes([GOOGLE_SCOPES[2].id], gatewayOperations.verification_token.scopes), []);
});

test("URL Inspection accepts canonical pages for the published origin only", () => {
  assert.equal(searchConsoleInspectionUrl(site), site);
  assert.equal(searchConsoleInspectionUrl(site, "/pricing"), site + "pricing");
  assert.equal(searchConsoleInspectionUrl(site, site + "pricing"), site + "pricing");
  for (const input of ["https://other.example.test/", "//other.example.test/", site + "#/pricing", "/pricing?token=private", "https://user@connector.example.test/", "http://connector.example.test/"]) {
    assert.throws(() => searchConsoleInspectionUrl(site, input), { code: "SEARCH_CONSOLE_INSPECTION_URL" });
  }
  const detail = gatewayDetail("inspect_url", site, connection);
  assert.deepEqual(readTimelineDetail({ ...detail, body: { inspectionUrl: site + "pricing" } }),
    { ...detail, body: { inspectionUrl: site + "pricing" }, outcome: undefined });
});

test("gateway timeline keeps request details on failures without admitting credentials or arbitrary response fields", () => {
  const detail = gatewayDetail("verification_token", site, connection);
  const safe = readTimelineDetail({ ...detail, access_token: "private", body: { ...detail.body, secret: "private", Authorization: "private" } });
  assert.deepEqual(safe, { ...detail, outcome: undefined });
  assert.doesNotMatch(JSON.stringify(safe), /private/);
  assert.equal(readTimelineDetail({ ...detail, path: "https://evil.test/" }), undefined);
  assert.deepEqual(connectorTimelineResult("call_gateway_connection", { success: false, timeline: { ...detail, outcome: "Additional permissions needed." } }), { ...detail, outcome: "Additional permissions needed.", state: "failed" });
});

test("reconnect cards stream alongside the failed gateway request and survive saved history", async () => {
  const request = { id: "a".repeat(24), connectionId: connection._id, name: connection.name, kind: "reconnect", scopes: [GOOGLE_SCOPES[2].id], description: "Get a verification tag." };
  const history: any[] = [], events: any[] = [];
  const agent = { async *streamEnhancedResponse() {
    yield { type: "tool_response", tool_name: "call_gateway_connection", tool_call_id: "gateway",
      content: JSON.stringify({ success: false, connectorRequest: request, timeline: gatewayDetail("verification_token", site, connection) }) };
  } };
  const chat = { toGeminiFormat: () => [], addMessage: (role: string, content: string, metadata: any) => history.push({ role, content, ...metadata, timestamp: new Date().toISOString() }), saveToDatabase: async () => {} };
  await streamWithAdvancedLangGraph(agent as any, chat as any, "Set up Search Console", "", event => events.push(event), "connector-run", {} as any);
  assert.equal(events[0].type, "connector_request");
  assert.equal(events[1].type, "run_activity");
  assert.equal(events[1].status, "failed");
  assert.equal(events[1].detail.kind, "connector");
  assert.equal(readConnectorRequest(events[0].connectorRequest)?.kind, "reconnect");
  const messages = normalizeHistory(history);
  assert.equal(messages.find(message => message.kind === "connector-request")?.connectorRequest?.id, request.id);
  const saved = new ChatHistoryManager('connector-history-test');
  for (const entry of history) saved.addMessage(entry.role, entry.content, entry);
  const wire = saved.toReactFormat();
  assert.equal(wire[0].role, 'connector-request');
  const restored = normalizeHistory(wire);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].kind, 'connector-request');
  assert.equal(restored[0].text, '');
  assert.equal(restored[0].connectorRequest?.id, request.id);
  // Older servers serialized these status entries as regular model messages.
  assert.equal(normalizeHistory([{ ...wire[0], role: 'model' }])[0].kind, 'connector-request');
});

test('gateway permission waits remain structured and are not reported as failed executions', async () => {
  const events: any[] = [];
  const history: any[] = [];
  const agent = { async *streamEnhancedResponse() {
    yield { type: 'tool_response', tool_name: 'call_gateway_connection', tool_call_id: 'pending-verification', content: JSON.stringify({
      success: false, status: 'awaiting_user', timeline: gatewayDetail('verify', site, connection),
    }) };
  } };
  const chat = { toGeminiFormat: () => [], addMessage: (role: string, content: string, metadata: any) => history.push({ role, content, ...metadata }), saveToDatabase: async () => {} };
  await streamWithAdvancedLangGraph(agent as any, chat as any, 'Verify the site', '', event => events.push(event), 'pending-run', {} as any);
  const activity = events.find(event => event.type === 'run_activity');
  assert.equal(activity.status, 'completed');
  assert.equal(activity.detail.state, 'pending');
  assert.equal(activity.detail.method, 'POST');
  assert.equal(activity.detail.path, gatewayDetail('verify', site, connection).path);
  assert.equal(history[0].timelineDetail.state, 'pending');
  const stored = new Session({ chatHistory: [{ ...history[0], timestamp: new Date(), timelineDetail: {
    ...history[0].timelineDetail, headers: { Accept: 'application/json', Authorization: 'Bearer hidden' },
  } }] }).toObject();
  const detail = readTimelineDetail(stored.chatHistory[0].timelineDetail);
  assert.equal(detail?.kind === 'connector' && detail.state, 'pending');
  assert.deepEqual(detail?.kind === 'connector' && detail.headers, { Accept: 'application/json' });
  assert.doesNotMatch(JSON.stringify(stored), /Bearer hidden/);
});
