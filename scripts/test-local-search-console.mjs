// Isolated local MongoDB/storage integration; Google HTTP is simulated, never a live OAuth claim.

import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync, existsSync } from "node:fs";
import dotenv from "dotenv";
import express from "express";
import mongoose from "mongoose";

const suffix = randomBytes(6).toString("hex");
const database = "bump_seo_test_" + suffix;
const projectBucket = "bump-seo-project-" + suffix;
const publishedBucket = "bump-seo-published-" + suffix;
const userId = "local|seo-fixture";
const subdomain = "seo-fixture-" + suffix;
const site = "https://" + subdomain + ".example.test/";
const profilePath = new URL("../.local/env", import.meta.url);
const profile = existsSync(profilePath) ? dotenv.parse(readFileSync(profilePath)) : {};
const mongoPort = profile.BUMP_LOCAL_MONGO_PORT || "27017";
const storagePort = profile.BUMP_LOCAL_STORAGE_PORT || "4443";
if (![mongoPort, storagePort].every(port => /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535)) throw new Error("Invalid local infrastructure port");
Object.assign(process.env, {
  NODE_ENV: "test", BUMP_LOCAL_MODE: "true", BUMP_LOCAL_STORAGE_ORIGIN: "http://127.0.0.1:" + storagePort,
  BUMP_LOCAL_CREDENTIAL_KEY: randomBytes(32).toString("hex"), GCP_BUCKET_NAME: projectBucket, GCP_PUBLISHED_BUCKET_NAME: publishedBucket,
  GOOGLE_SEARCH_CONSOLE_CLIENT_ID: "local-fixture", GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET: "local-fixture",
  SUPABASE_OAUTH_CLIENT_ID: 'local-fixture', SUPABASE_OAUTH_CLIENT_SECRET: 'local-fixture',
  CREDENTIAL_BROKER_ENABLED: 'true', CREDENTIAL_BROKER_INTERNAL_SECRET: randomBytes(32).toString('hex'),
});
delete process.env.REDIS_URI;
const { createStorage } = await import("../server/local/storage.js");
const { default: Project } = await import("../server/models/ProjectMetadata.mongoose.js");
const { ProjectSeoReview } = await import("../server/models/ProjectSeo.mongoose.js");
const { SearchConsoleConnection, SearchConsoleLink, ConnectorApproval } = await import("../server/models/ProjectSearchConsole.mongoose.js");
const { default: analytics } = await import("../server/routes/projectAnalyticsRoutes.js");
const { searchConsoleOAuth, workspaceSearchConsole } = await import("../server/routes/projectSeoRoutes.js");
const { default: githubBrokerRoutes } = await import('../server/routes/githubBrokerRoutes.js');
const { GitHubApiLink } = await import('../server/models/GitHub.mongoose.js');
const { saveGitHubAccount } = await import('../server/services/github/accounts.js');
const { ConnectorLinkRequestModel } = await import('../server/models/ConnectorLinkRequest.mongoose.js');
const { connectorLinkDecision } = await import('../server/services/connectorLinkRequests.js');
const { default: searchConsoleBrokerRoutes } = await import('../server/routes/searchConsoleBrokerRoutes.js');
const { default: supabaseBrokerRoutes } = await import('../server/routes/supabaseBrokerRoutes.js');
const { workspaceSupabase } = await import('../server/routes/projectSupabaseRoutes.js');
const { default: supabaseOAuth } = await import('../server/routes/supabaseOAuthRoutes.js');
const { default: Workspace } = await import('../server/models/Workspace.mongoose.js');
const { SupabaseOrganizationGrant, ENCRYPTED_FIELDS } = await import('../server/models/SupabaseConnection.mongoose.js');
const { ProjectSupabaseBinding } = await import('../server/models/ProjectSupabaseBinding.mongoose.js');
const { requireInternalRequest } = await import('../server/services/credentials/InternalRequestAuth.js');
const { connectorState, gatewayCall, decideConnectorRequest, updateConnection, linkConnection, deleteConnection } = await import("../server/services/seo/connector.js");
const { GOOGLE_SCOPES } = await import("../src/lib/builder/connectors.js");
const { createConnectorTools } = await import("../server/tools/ConnectorTools.js");
const { createProjectTrafficTool } = await import("../server/tools/ProjectTrafficTool.js");
const { recordPageView } = await import("../server/services/projectTraffic.js");
const { default: WorkspaceMember } = await import("../server/models/WorkspaceMember.mongoose.js");
const { cacheSourceBundle, sourceObjectPaths } = await import("../server/services/sourceBundle.js");
const { projectStoragePrefix } = await import("../server/services/projectStorage.js");
const { readAgentPermissions, writeAgentPermissions, requestAgentApproval, agentActionDecision, claimAgentAction } = await import('../server/services/agentPermissions.js');
await mongoose.connect("mongodb://127.0.0.1:" + mongoPort + "/?directConnection=true", { dbName: database, serverSelectionTimeoutMS: 4000 });
const id = new mongoose.Types.ObjectId();
const workspaceId = new mongoose.Types.ObjectId();
const aiProjectId = new mongoose.Types.ObjectId();
const storage = createStorage();
const [preview] = await storage.createBucket(projectBucket);
const [published] = await storage.createBucket(publishedBucket);
const previewPrefix = projectStoragePrefix(userId, String(aiProjectId)) + "preview/versions/00000000-0000-4000-8000-000000000000/";
const publishedPrefix = "project-" + subdomain + "/";
const app = express();
app.use(express.json({ verify: (req, _res, body) => { req.rawBody = Buffer.from(body); } }));
app.use('/internal/github', requireInternalRequest, githubBrokerRoutes);
app.use('/internal/search-console', requireInternalRequest, searchConsoleBrokerRoutes);
app.use('/internal/supabase', requireInternalRequest, supabaseBrokerRoutes);
app.use("/api/integrations/search-console", searchConsoleOAuth);
app.use('/api/integrations/supabase', supabaseOAuth);
app.use('/workspaces/:workspaceId/search-console', (req, _res, next) => { req.userId = req.get('X-Test-User') || userId; next(); }, workspaceSearchConsole);
app.use('/workspaces/:workspaceId/supabase', (req, _res, next) => { req.userId = req.get('X-Test-User') || userId; next(); }, workspaceSupabase);
app.use("/analytics", async (req, _res, next) => {
  req.userId = userId;
  req.userProjectRole = req.get("X-Test-Role") || "owner";
  req.project = await Project.findById(id);
  next();
}, analytics);
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://localhost:" + server.address().port;
process.env.BUMP_LOCAL_APP_ORIGIN = origin;
process.env.CREDENTIAL_BROKER_INTERNAL_URL = origin;
const request = globalThis.fetch;
let verified = false;
let submitted = false;
let exchanges = 0;
let githubReads = 0;
let performanceProperty = site;
let performanceFixture = "complete";
const verificationTag = '<meta name="google-site-verification" content="local_public_verification_fixture">';
const mockScopes = ["webmasters.readonly", "webmasters", "siteverification"].map(item => "https://www.googleapis.com/auth/" + item).join(" ");
globalThis.fetch = async (input, init) => {
  const url = new URL(input);
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return request(input, init);
  if (url.hostname === 'api.supabase.com') {
    if (url.pathname === '/v1/oauth/token') {
      assert.equal(init.body.get('code'), 'synthetic-supabase-code');
      assert.match(init.body.get('code_verifier'), /^[\w-]{64}$/);
      return Response.json({ access_token: 'mock-supabase-access', refresh_token: 'mock-supabase-refresh', expires_in: 3600 });
    }
    assert.equal(url.pathname, '/v1/organizations');
    return Response.json([{ slug: 'fixture-organization', name: 'Fixture organization' }]);
  }
  if (url.hostname === 'api.github.com') {
    if (url.pathname === '/user') return Response.json({ id: 42, login: 'fixture' });
    assert.equal(url.pathname, '/user/repos');
    githubReads++;
    return Response.json([{ full_name: 'fixture/repo', private: true }]);
  }
  if (url.hostname === "oauth2.googleapis.com") {
    exchanges++;
    assert.equal(init.body.get("code"), "synthetic-google-code");
    assert.match(init.body.get("code_verifier"), /^[\w-]{43}$/);
    return Response.json({ access_token: "mock-access-secret", refresh_token: "mock-refresh-secret", expires_in: 3600, scope: mockScopes });
  }
  assert.equal(init.headers.Authorization, "Bearer mock-access-secret");
  if (url.hostname === "searchconsole.googleapis.com") {
    assert.equal(url.pathname, "/v1/urlInspection/index:inspect");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), { inspectionUrl: site + "events", siteUrl: site });
    return Response.json({ inspectionResult: { indexStatusResult: { verdict: "PASS", lastCrawlTime: "2026-11-09T08:00:00Z" } } });
  }
  assert.equal(url.hostname, "www.googleapis.com");
  if (url.pathname === "/siteVerification/v1/token") return Response.json({ token: verificationTag });
  if (url.pathname === "/siteVerification/v1/webResource") { verified = true; return Response.json({ id: "verified" }); }
  if (url.pathname === "/webmasters/v3/sites") return Response.json({ siteEntry: verified ? [{ siteUrl: performanceProperty, permissionLevel: "siteOwner" }] : [] });
  if (init.method === "PUT") {
    if (url.pathname.includes("/sitemaps/")) submitted = true;
    return new Response(null, { status: 204 });
  }
  if (url.pathname.endsWith("/sitemaps")) return Response.json({ sitemap: submitted ? [{ path: site + "sitemap.xml", errors: 0 }] : [] });
  const query = JSON.parse(init.body);
  assert.equal(url.pathname.split("/")[4], encodeURIComponent(performanceProperty));
  if (performanceProperty === site) assert.deepEqual(query.dimensionFilterGroups, []);
  else {
    const filter = new RegExp(query.dimensionFilterGroups[0].filters[0].expression);
    assert.ok(filter.test(site + "events"));
    assert.ok(!filter.test("https://other.example.test/"));
  }
  if (performanceFixture === "empty" || (performanceFixture === "totals-only" && query.dimensions?.length)) return Response.json({});
  if (!query.dimensions?.length) return Response.json({ rows: [{ clicks: 7, impressions: 80, ctr: 0.0875, position: 3.5 }] });
  return Response.json({ rows: [{ ...(query.dimensions?.length ? { keys: query.dimensions.map(dimension => ({ query: "events this weekend", page: site + "events", country: "pak", device: "DESKTOP", date: query.startDate })[dimension]) } : {}), clicks: 3, impressions: 10, ctr: 0.3, position: 2 }] });
};
const api = (path = "", method = "GET", body, role = "owner") => request(origin + "/analytics/seo" + path, {
  method, headers: { "Content-Type": "application/json", "X-Test-Role": role }, ...(body ? { body: JSON.stringify(body) } : {}),
});
const goodHtml = '<!doctype html><html lang="en"><head><title>Find Gather Events</title><meta name="viewport" content="width=device-width"><meta name="description" content="Find local gatherings, free events and outdoor activities with your community."><meta property="og:title" content="Find Gather Events"><meta property="og:description" content="Find local gatherings and free events."><meta property="og:image" content="/events.png"></head><body><h1>Gather Events</h1><p>Discover upcoming local gatherings and outdoor activities in your neighborhood.</p></body></html>';
const issue = (report, id) => report.findings.find(finding => finding.id === id);
try {
  assert.equal((await request(origin + '/internal/search-console/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
  await WorkspaceMember.create({ workspaceId, userId, role: "owner" });
  await Workspace.collection.insertOne({ _id: workspaceId, name: 'Connector test workspace', supabaseConnectorEnabled: true });
  await WorkspaceMember.create({ workspaceId, userId: "local|collaborator", role: "admin" });
  await WorkspaceMember.create({ workspaceId, userId: "local|viewer", role: "viewer" });
  await Project.collection.insertOne({ _id: id, aiProjectId, userId, workspaceId, name: "Connector verification", status: "active", hasSuccessfulBuild: false,
    internalPreviewStorageUserId: userId, internalPreviewPath: previewPrefix, internalPreviewRevision: "v1", checkpointGeneration: "100" });
  await cacheSourceBundle(sourceObjectPaths(userId, String(aiProjectId), null).bundle, {
    schemaVersion: 1, projectId: String(aiProjectId), checkpointId: null, generation: "100",
    files: [], omitted: [], omittedFileCount: 0, truncated: false,
  });
  assert.equal((await api("/scan", "POST", { automatic: true })).status, 409);
  await Project.updateOne({ _id: id }, { $set: { hasSuccessfulBuild: true } });
  await preview.file(previewPrefix + "index.html").save(goodHtml.replace('lang="en"', ""));
  const competing = await Promise.all([api("/scan", "POST", { automatic: true }), api("/scan", "POST", { automatic: true })]);
  for (const result of competing) assert.equal(result.status, 200);
  const first = await (await api()).json();
  assert.equal(first.status, "complete");
  assert.equal(first.partial, false);
  assert.equal(issue(first, "basics").impact, "medium");
  assert.equal(issue(first, "acquisition").impact, "skipped");
  assert.equal((await ProjectSeoReview.find({ _id: String(id) })).length, 1);
  const same = await (await api("/scan", "POST", { automatic: true })).json();
  assert.equal(same.scannedAt, first.scannedAt);
  assert.deepEqual((await (await api("/findings/basics", "PATCH", { ignored: true })).json()).ignored, ["basics"]);
  assert.equal((await api("/repair", "POST", { findings: ["basics"] })).status, 409);
  await api("/findings/basics", "PATCH", { ignored: false });
  const repair = await (await api("/repair", "POST", { findings: ["basics", "sitemap"] })).json();
  assert.match(repair.prompt, /Add a sitemap/);
  assert.match(repair.prompt, /Some basic page setup/);
  await preview.file(previewPrefix + "index.html").save(goodHtml);
  await Project.updateOne({ _id: id }, { $set: { internalPreviewRevision: "v2" } });
  assert.equal((await (await api()).json()).stale, true);
  assert.deepEqual((await (await api()).json()).pendingVerification.sort(), ["basics", "sitemap"]);
  const rescanned = await (await api("/scan", "POST", { automatic: false })).json();
  assert.equal(issue(rescanned, "basics").impact, "pass");
  assert.deepEqual(rescanned.pendingVerification, []);
  assert.equal((await api("/google/connect", "POST", {})).status, 409);

  const workspaceBase = origin + '/workspaces/' + workspaceId + '/search-console';
  const workspaceApi = (path, method = 'GET', body, identity = userId) => request(workspaceBase + path, {
    method, headers: { 'Content-Type': 'application/json', 'X-Test-User': identity }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.equal((await workspaceApi('/connectors', 'GET', undefined, 'local|outsider')).status, 403);
  assert.equal((await workspaceApi('/google/connect', 'POST', {}, 'local|viewer')).status, 403);
  const dashboardConnect = await workspaceApi('/google/connect', 'POST', {});
  assert.equal(dashboardConnect.status, 200, await dashboardConnect.clone().text());
  const dashboardUrl = new URL((await dashboardConnect.json()).url);
  assert.equal(dashboardUrl.searchParams.get('scope'), GOOGLE_SCOPES[0].id);
  const dashboardCookie = dashboardConnect.headers.get('set-cookie').split(';', 1)[0];
  const dashboardCallback = origin + '/api/integrations/search-console/callback?state=' + dashboardUrl.searchParams.get('state') + '&code=synthetic-google-code';
  assert.equal((await request(dashboardCallback, { redirect: 'manual' })).status, 400);
  const dashboardComplete = await request(dashboardCallback, { headers: { Cookie: dashboardCookie }, redirect: 'manual' });
  assert.equal(dashboardComplete.status, 302, await dashboardComplete.clone().text());
  assert.match(dashboardComplete.headers.get('location'), /\/dashboard\?connector=google_search_console&google=connected/);
  const dashboardState = await (await workspaceApi('/connectors')).json();
  assert.equal(dashboardState.connections.length, 1);
  assert.equal(dashboardState.connections[0].projects.length, 0);
  assert.equal(dashboardState.currentId, undefined);
  assert.equal(await SearchConsoleLink.countDocuments(), 0);
  const dashboardId = dashboardState.connections[0].id;
  assert.equal((await workspaceApi('/connectors/' + dashboardId, 'PATCH', { name: 'Other owner' }, 'local|collaborator')).status, 403);
  assert.equal((await workspaceApi('/connectors/' + dashboardId, 'PATCH', { name: 'Dashboard connection' })).status, 200);
  assert.equal((await workspaceApi('/connectors/' + dashboardId, 'DELETE')).status, 200);
  exchanges = 0;

  const supabaseBase = origin + '/workspaces/' + workspaceId + '/supabase';
  const supabaseRequest = (path, method = 'GET', identity = userId) => request(supabaseBase + path, {
    method, headers: { 'Content-Type': 'application/json', 'X-Test-User': identity }, ...(method === 'POST' ? { body: '{}' } : {}),
  });
  assert.equal((await supabaseRequest('/authorize', 'POST', 'local|viewer')).status, 403);
  const organizationConnect = await supabaseRequest('/authorize', 'POST');
  assert.equal(organizationConnect.status, 200, await organizationConnect.clone().text());
  const organizationUrl = new URL((await organizationConnect.json()).authorizationUrl);
  const organizationCookie = organizationConnect.headers.get('set-cookie').split(';', 1)[0];
  const organizationCallback = origin + '/api/integrations/supabase/callback?state=' + organizationUrl.searchParams.get('state') + '&code=synthetic-supabase-code';
  assert.equal((await request(organizationCallback, { redirect: 'manual' })).status, 400);
  const organizationComplete = await request(organizationCallback, { headers: { Cookie: organizationCookie }, redirect: 'manual' });
  assert.match(organizationComplete.headers.get('location'), /\/dashboard\?connector=supabase&supabase=connected/);
  const orgs = await (await supabaseRequest('/organizations')).json();
  assert.deepEqual(orgs.organizations, [{ id: 'fixture-organization', name: 'Fixture organization' }]);
  const orgGrant = await SupabaseOrganizationGrant.findOne({ workspaceId }).select(ENCRYPTED_FIELDS).lean();
  assert.ok(orgGrant.ciphertext);
  assert.doesNotMatch(JSON.stringify(orgGrant), /mock-supabase-(access|refresh)/);
  assert.equal(await ProjectSupabaseBinding.countDocuments(), 0);

  const tools = createConnectorTools("project-" + aiProjectId, userId, () => ["get_app_database_schema", "call_gateway_connection"]);
  const call = (name, input = {}) => tools.find(tool => tool.name === name).execute(input);
  const describeConnector = async connector_id => (await call("list_app_connectors", { connector_id })).connectors[0];
  const initialCatalog = await call("list_app_connectors");
  assert.deepEqual(initialCatalog.connectors.map(item => item.id), ["github", "google_search_console", "database", "supabase"]);
  assert.ok(initialCatalog.connectors.every(item => !("instructions" in item) && !("operations" in item)));
  assert.match((await describeConnector("google_search_console")).reason, /published URL/);
  assert.equal((await describeConnector("supabase")).status, "available");
  assert.deepEqual((await describeConnector("database")).toolsRegisteredForRun, ["get_app_database_schema"]);
  assert.equal((await call("list_app_connectors", { connector_id: "unknown" })).success, false);
  const viewerInventory = createConnectorTools("project-" + aiProjectId, "local|viewer").find(tool => tool.name === "list_app_connectors");
  await assert.rejects(viewerInventory.execute({}), { statusCode: 403 });


  // Connector discovery is read-only. A first real gateway operation creates a
  // project-scoped request, and a new grant stays unlinked until explicitly chosen.
  assert.equal(await ConnectorLinkRequestModel.countDocuments(), 0);
  const githubAccount = await saveGitHubAccount({
    workspaceId: String(workspaceId), userId, kind: 'api', method: 'token', label: 'Fixture GitHub',
    token: { access_token: 'ghp_localConnectorFixtureOnly', scope: 'read:user,repo' },
  });
  const githubWait = await call("call_gateway_connection", { operation: "github_repositories" });
  assert.equal(githubWait.status, 'awaiting_user');
  assert.equal(githubWait.connectorRequest.connector, 'github');
  assert.equal(githubReads, 0);
  const githubRequestId = githubWait.connectorRequest.id;
  const draftProject = await Project.findById(id);
  await assert.rejects(connectorLinkDecision(draftProject, 'local|collaborator', 'admin', githubRequestId), { statusCode: 404 });
  assert.deepEqual((await connectorLinkDecision(draftProject, userId, 'owner', githubRequestId)).connections,
    [{ id: githubAccount, name: 'Fixture GitHub', visibility: 'private' }]);
  assert.equal((await connectorLinkDecision(draftProject, userId, 'owner', githubRequestId, { decision: 'skip' })).status, 'skipped');
  assert.equal(await GitHubApiLink.countDocuments(), 0);
  const secondGitHub = (await call("call_gateway_connection", { operation: "github_repositories" })).connectorRequest.id;
  await assert.rejects(connectorLinkDecision(draftProject, userId, 'owner', secondGitHub, { decision: 'link', connectionId: String(new mongoose.Types.ObjectId()) }), { status: 404 });
  assert.equal((await connectorLinkDecision(draftProject, userId, 'owner', secondGitHub)).status, 'pending');
  assert.equal((await connectorLinkDecision(draftProject, userId, 'owner', secondGitHub, { decision: 'link', connectionId: githubAccount })).status, 'linked');
  assert.equal((await call("call_gateway_connection", { operation: "github_repositories" })).result[0].full_name, 'fixture/repo');
  assert.equal(githubReads, 1);

  const requiresPublicSite = await call("call_gateway_connection", { operation: "sitemaps" });
  assert.match(requiresPublicSite.error, /published project URL/);
  const googleWait = await call("call_gateway_connection", { operation: "sites" });
  assert.equal(googleWait.status, 'awaiting_user');
  assert.equal(googleWait.connectorRequest.connector, 'google_search_console');
  const googleRequestId = googleWait.connectorRequest.id;
  assert.deepEqual((await connectorLinkDecision(draftProject, userId, 'owner', googleRequestId)).connections, []);
  const accountAuthorization = await api('/google/connect', 'POST', { accountOnly: true });
  assert.equal(accountAuthorization.status, 200, await accountAuthorization.clone().text());
  const accountUrl = new URL((await accountAuthorization.json()).url);
  assert.equal(accountUrl.searchParams.get('scope'), GOOGLE_SCOPES[0].id);
  const accountCookie = accountAuthorization.headers.get('set-cookie').split(';', 1)[0];
  const accountReturn = await request(origin + '/api/integrations/search-console/callback?state=' + accountUrl.searchParams.get('state') + '&code=synthetic-google-code', {
    headers: { Cookie: accountCookie }, redirect: 'manual',
  });
  assert.equal(accountReturn.headers.get('location'), origin + '/projects/' + id + '/builder');
  const cancelledAuthorization = await api('/google/connect', 'POST', { accountOnly: true, popup: true });
  const cancelledAttempt = await cancelledAuthorization.json();
  const cancelledUrl = new URL(cancelledAttempt.url);
  const cancelledCookie = cancelledAuthorization.headers.get('set-cookie').split(';', 1)[0];
  const cancelled = await request(origin + '/api/integrations/search-console/callback?state=' + cancelledUrl.searchParams.get('state') + '&error=access_denied', {
    headers: { Cookie: cancelledCookie }, redirect: 'manual',
  });
  assert.equal(cancelled.status, 200);
  assert.match(cancelled.headers.get('content-type'), /text\/html/);
  const cancelledPage = await cancelled.text();
  assert.ok(cancelledPage.includes(`new BroadcastChannel("bump:search-console:${cancelledAttempt.resultId}").postMessage("error")`));
  assert.ok(cancelledPage.includes('window.close()'));
  assert.equal(await SearchConsoleLink.countDocuments(), 0);
  const accountChoices = (await connectorLinkDecision(draftProject, userId, 'owner', googleRequestId)).connections;
  assert.equal(accountChoices.length, 1);
  assert.equal((await connectorLinkDecision(draftProject, userId, 'owner', googleRequestId, { decision: 'link', connectionId: accountChoices[0].id })).status, 'linked');
  assert.equal((await describeConnector("google_search_console")).status, 'connected');
  verified = true;
  const verifiedSites = await call("call_gateway_connection", { operation: "sites" });
  assert.equal(verifiedSites.success, true);
  assert.deepEqual(verifiedSites.result.properties, [{ siteUrl: site, permissionLevel: 'siteOwner' }]);
  verified = false;
  assert.equal((await SearchConsoleLink.findById(String(id)).lean()).site, undefined);
  await SearchConsoleLink.deleteOne({ _id: String(id) });
  await SearchConsoleConnection.deleteOne({ _id: accountChoices[0].id });
  exchanges = 0;

  await Workspace.updateOne({ _id: workspaceId }, { $set: { supabaseConnectorEnabled: false } });
  assert.equal((await describeConnector("supabase")).status, "disabled");
  await Workspace.updateOne({ _id: workspaceId }, { $set: { supabaseConnectorEnabled: true } });
  await ProjectSupabaseBinding.create({ projectId: id, aiProjectId, workspaceId, connectionId: orgGrant._id,
    projectRef: "fixture", projectName: "Synthetic project", organizationName: "Fixture organization",
    projectUrl: "https://fixture.supabase.co", publishableKey: "synthetic-public-key", connectedBy: userId });
  const supabaseDetail = await describeConnector("supabase");
  assert.equal(supabaseDetail.status, "connected");
  assert.doesNotMatch(JSON.stringify(supabaseDetail), /synthetic-public-key|Fixture organization/);
  assert.equal((await describeConnector("database")).status, "unavailable");
  await SupabaseOrganizationGrant.updateOne({ _id: orgGrant._id }, { $set: { status: "reauthorize" } });
  assert.equal((await describeConnector("supabase")).status, "reconnect");
  await SupabaseOrganizationGrant.updateOne({ _id: orgGrant._id }, { $set: { status: "connected" } });
  await ProjectSupabaseBinding.deleteOne({ projectId: id });

  const approvalProject = await Project.findById(id);
  await writeAgentPermissions(String(workspaceId), userId, { modifyDatabase: 'ask' });
  assert.equal((await readAgentPermissions(String(workspaceId), userId)).modifyDatabase, 'ask');
  assert.equal((await readAgentPermissions(String(workspaceId), 'local|collaborator')).modifyDatabase, 'allow');
  await assert.rejects(writeAgentPermissions(String(workspaceId), 'local|outsider', { modifyDatabase: 'allow' }), { statusCode: 403 });
  await assert.rejects(writeAgentPermissions(String(workspaceId), userId, { 'publishProject.$set': 'allow' }), { statusCode: 400 });
  const builderApproval = await requestAgentApproval(approvalProject, userId, 'setup_app_database', { provisionOnly: true }, 'modifyDatabase');
  const approvalId = builderApproval.connectorRequest.id;
  await assert.rejects(claimAgentAction(approvalProject, userId, approvalId), { statusCode: 403 });
  assert.equal((await agentActionDecision(approvalProject, 'local|collaborator', approvalId, 'approve')).status, 'expired');
  assert.equal((await agentActionDecision(approvalProject, userId, approvalId, 'always')).status, 'approved');
  assert.equal((await readAgentPermissions(String(workspaceId), userId)).modifyDatabase, 'allow');
  const claims = await Promise.allSettled([claimAgentAction(approvalProject, userId, approvalId), claimAgentAction(approvalProject, userId, approvalId)]);
  assert.equal(claims.filter(item => item.status === 'fulfilled').length, 1);
  const claimedAction = claims.find(item => item.status === 'fulfilled').value;
  assert.deepEqual(claimedAction.input, { provisionOnly: true });
  await claimedAction.finish(true);
  assert.equal((await agentActionDecision(approvalProject, userId, approvalId)).status, 'completed');
  const publication = await requestAgentApproval(approvalProject, userId, 'publish_current_project', { subdomain }, 'publishProject');
  await Project.updateOne({ _id: id }, { $set: { internalPreviewRevision: 'newer-draft' } });
  await assert.rejects(agentActionDecision(await Project.findById(id), userId, publication.connectorRequest.id, 'approve'), { code: 'AGENT_ACTION_STALE' });
  await Project.updateOne({ _id: id }, { $set: { internalPreviewRevision: approvalProject.internalPreviewRevision } });

  await published.file(publishedPrefix + "index.html").save(goodHtml);
  await published.file(publishedPrefix + "sitemap.xml").save("<urlset><url><loc>" + site + "</loc></url></urlset>");
  await Project.updateOne({ _id: id }, { $set: { publishedUrl: site, publishedSubdomain: subdomain, lastPublishedAt: new Date(), publishVisibility: "public" } });
  assert.equal((await api("/google/connect", "POST", {}, "editor")).status, 403);
  const begin = await api("/google/connect", "POST", { manage: true });
  assert.equal(begin.status, 200, await begin.clone().text());
  const google = new URL((await begin.json()).url);
  const state = google.searchParams.get("state");
  assert.equal(google.origin, "https://accounts.google.com");
  assert.equal(google.searchParams.get("code_challenge_method"), "S256");
  assert.equal(google.searchParams.get('scope'), GOOGLE_SCOPES.map(scope => scope.id).join(' '));
  const cookie = begin.headers.get("set-cookie").split(";", 1)[0];
  const callback = origin + "/api/integrations/search-console/callback?state=" + state + "&code=synthetic-google-code";
  assert.equal(google.searchParams.get("redirect_uri"), origin + "/api/integrations/search-console/callback/local");
  const local = origin + "/api/integrations/search-console/callback/local?state=" + state + "&code=synthetic-google-code";
  const relayed = await request(local + "&returnTo=https://unrelated.example/", { redirect: "manual" });
  assert.equal(relayed.status, 302);
  assert.equal(relayed.headers.get("location"), callback);
  assert.equal(relayed.headers.get("set-cookie"), null);
  assert.equal((await request(local + "&code=duplicate", { redirect: "manual" })).status, 400);
  assert.equal(exchanges, 0);
  assert.equal((await request(callback, { redirect: "manual" })).status, 400);
  const completed = await request(callback, { headers: { Cookie: cookie }, redirect: "manual" });
  assert.equal(completed.status, 302, await completed.clone().text());
  assert.equal(new URL(completed.headers.get("location")).pathname, "/projects/" + id + "/builder");
  assert.match(completed.headers.get("location"), /google=connected&googleResult=/);
  assert.equal((await request(callback, { headers: { Cookie: cookie }, redirect: "manual" })).status, 400);
  assert.equal(exchanges, 1);
  const link = await SearchConsoleLink.findById(String(id)).lean();
  const encrypted = await SearchConsoleConnection.findById(link.connectionId).lean();
  assert.ok(encrypted.credential.ciphertext);
  assert.doesNotMatch(JSON.stringify(encrypted), /mock-access-secret|mock-refresh-secret/);
  assert.equal((await (await api("/google?range=7")).json()).status, "unverified");
  const project = await Project.findById(id);
  const connectorView = await connectorState(project, userId);
  assert.equal(connectorView.connections.length, 1);
  assert.equal(connectorView.currentId, link.connectionId);
  assert.equal(connectorView.connections[0].sharing, "private");
  assert.equal(connectorView.connections[0].approval, "ask");
  assert.equal(connectorView.connections[0].projects[0].id, String(id));
  assert.doesNotMatch(JSON.stringify(connectorView), /mock-access-secret|mock-refresh-secret|ciphertext/);
  assert.equal((await connectorState(project, "local|collaborator")).connections.length, 0);
  await assert.rejects(gatewayCall(project, "local|collaborator", link.connectionId, "sites"), { code: "CONNECTOR_FORBIDDEN" });
  await assert.rejects(gatewayCall(project, userId, link.connectionId, "__proto__"), { code: "CONNECTOR_INPUT" });
  const read = await gatewayCall(project, userId, link.connectionId, "sites");
  assert.equal(read.success, true);
  assert.equal(read.timeline.method, "GET");
  await updateConnection(project, userId, link.connectionId, { scopes: [GOOGLE_SCOPES[0].id] });
  const reconnect = await gatewayCall(project, userId, link.connectionId, "verification_token");
  assert.equal(reconnect.connectorRequest.kind, "reconnect");
  assert.deepEqual(reconnect.connectorRequest.scopes, [GOOGLE_SCOPES[2].id]);
  assert.equal(reconnect.timeline.path, "/siteVerification/v1/token");
  await decideConnectorRequest(project, userId, reconnect.connectorRequest.id, "skip");
  await updateConnection(project, userId, link.connectionId, { scopes: GOOGLE_SCOPES.map(item => item.id) });
  const prepared = await gatewayCall(project, userId, link.connectionId, "verification_token");
  assert.equal(prepared.result.tag, verificationTag);
  const approval = await gatewayCall(project, userId, link.connectionId, "verify");
  assert.equal(approval.connectorRequest.kind, "approval");
  assert.equal(verified, false);
  assert.equal((await decideConnectorRequest(project, userId, approval.connectorRequest.id, "approve")).status, "completed");
  assert.equal(verified, true);
  await assert.rejects(decideConnectorRequest(project, userId, approval.connectorRequest.id, "approve"), { code: "CONNECTOR_REQUEST_EXPIRED" });
  const sitemapApproval = await gatewayCall(project, userId, link.connectionId, "submit_sitemap");
  assert.equal(submitted, false);
  assert.equal((await decideConnectorRequest(project, userId, sitemapApproval.connectorRequest.id, "approve")).status, "completed");
  assert.equal(submitted, true);
  assert.equal((await call("list_connections")).currentId, link.connectionId);
  assert.equal((await call("get_connection_configuration", { connectionId: link.connectionId })).connection.approval, "ask");
  const googleDetail = await describeConnector("google_search_console");
  assert.equal(googleDetail.status, "connected");
  assert.equal(googleDetail.operations.search.write, false);
  assert.deepEqual(googleDetail.toolsRegisteredForRun, ["call_gateway_connection"]);
  assert.doesNotMatch(JSON.stringify(googleDetail), /mock-access-secret|mock-refresh-secret/);
  const savedGrant = await SearchConsoleConnection.findById(link.connectionId).lean();
  await SearchConsoleConnection.updateOne({ _id: link.connectionId }, { $set: { credential: {} } });
  const reconnectInventory = await describeConnector("google_search_console");
  assert.equal(reconnectInventory.status, "reconnect");
  assert.deepEqual(reconnectInventory.requiredScopes, [GOOGLE_SCOPES[0].id]);
  assert.match(reconnectInventory.nextStep, /Settings → Connectors → Google Search Console → Manage/);
  assert.match(reconnectInventory.nextStep, /only when the user asks/);
  await SearchConsoleConnection.updateOne({ _id: link.connectionId }, { $set: { credential: savedGrant.credential } });
  const analysis = await call("call_gateway_connection", { connectionId: link.connectionId, operation: "search", query: {
    startDate: new Date(Date.now() - 28 * 86400000).toISOString().slice(0, 10), endDate: new Date().toISOString().slice(0, 10),
    dimensions: ["page", "country", "device"], rowLimit: 1, startRow: 5, searchType: "image",
  } });
  assert.equal(analysis.success, true);
  assert.deepEqual(analysis.result.rows[0].keys, [site + "events", "pak", "DESKTOP"]);
  assert.equal(analysis.result.type, "image");
  assert.equal(analysis.result.nextStartRow, 6);
  assert.equal(analysis.timeline.body.startRow, 5);
  const totals = await call("call_gateway_connection", { connectionId: link.connectionId, operation: "search", query: { dimensions: [] } });
  assert.equal(totals.result.rows[0].clicks, 7);
  assert.deepEqual(totals.result.rows[0].keys, []);
  assert.doesNotMatch(JSON.stringify(analysis), /mock-access-secret|mock-refresh-secret/);
  const inspection = await call("call_gateway_connection", { connectionId: link.connectionId, operation: "inspect_url", inspectionUrl: "/events" });
  assert.equal(inspection.success, true);
  assert.equal(inspection.result.indexStatus.lastCrawlTime, "2026-11-09T08:00:00Z");
  assert.equal(inspection.timeline.body.inspectionUrl, site + "events");
  await assert.rejects(call("call_gateway_connection", { connectionId: link.connectionId, operation: "inspect_url", inspectionUrl: "https://another.example.test/" }), { code: "SEARCH_CONSOLE_INSPECTION_URL" });

  for (const [referrer, sourceTag, page] of [
    ["", "chatgpt.com", "/"], ["", "grok.com", "/"], ["", "meta.ai", "/"],
    ["www.google.com", "", "/"], ["www.bing.com", "", "/events"], ["yandex.com", "", "/events"],
  ]) {
    await recordPageView(String(id), { id: randomUUID(), session: randomUUID(), referrer, sourceTag, page, seconds: 12 }, "Mozilla/5.0 Chrome/140.0", "PK");
  }
  for (const userAgent of ["facebookexternalhit/1.1", "Twitterbot/1.0", "LinkedInBot/1.0", "meta-externalfetcher/1.1"]) {
    await recordPageView(String(id), { id: randomUUID(), session: randomUUID(), referrer: "facebook.com", page: "/", seconds: 0 }, userAgent, "PK");
  }
  const visitorTool = createProjectTrafficTool(String(aiProjectId), userId);
  const traffic = await visitorTool.execute({ channel: "search", range: "7" });
  assert.deepEqual(traffic.searchEngines, { visits: 3, pageViews: 3 });
  assert.deepEqual(traffic.aiAssistants, { visits: 3, pageViews: 3 });
  assert.deepEqual(traffic.sources.map(source => source.label), ["bing.com", "chatgpt.com", "google.com", "grok.com", "meta.ai", "yandex.com"]);
  const trafficApi = await (await request(origin + "/analytics?channel=search&range=7")).json();
  assert.deepEqual(traffic.pages, trafficApi.pages);
  assert.deepEqual(traffic.totals, trafficApi.totals);
  assert.deepEqual(traffic.sources, trafficApi.sources);
  assert.equal((await (await request(origin + "/analytics?channel=social&range=7")).json()).totals.visits, 0);
  assert.equal((await createProjectTrafficTool(String(aiProjectId), "local|viewer").execute({ channel: "search" })).success, false);
  await updateConnection(project, userId, link.connectionId, { enabled: false });
  assert.equal((await describeConnector("google_search_console")).status, "disabled");
  await assert.rejects(gatewayCall(project, userId, link.connectionId, "sites"), { code: "CONNECTOR_DISABLED" });
  await updateConnection(project, userId, link.connectionId, { enabled: true, sharing: "people", sharedWith: ["local|collaborator"] });
  assert.equal((await connectorState(project, "local|collaborator")).connections.length, 1);
  assert.equal((await gatewayCall(project, "local|collaborator", link.connectionId, "sites")).success, true);
  await assert.rejects(updateConnection(project, "local|collaborator", link.connectionId, { approval: "allow" }), { code: "CONNECTOR_FORBIDDEN" });
  await updateConnection(project, userId, link.connectionId, { sharing: "private" });
  await assert.rejects(gatewayCall(project, "local|collaborator", link.connectionId, "sites"), { code: "CONNECTOR_FORBIDDEN" });
  const collaboratorInventory = createConnectorTools("project-" + aiProjectId, "local|collaborator").find(tool => tool.name === "list_app_connectors");
  assert.equal((await collaboratorInventory.execute({ connector_id: "google_search_console" })).connectors[0].status, "available");
  const stale = await gatewayCall(project, userId, link.connectionId, "submit_sitemap");
  await Project.updateOne({ _id: id }, { $set: { customDomain: "different.example.test", customDomainStatus: "active" } });
  await assert.rejects(decideConnectorRequest(await Project.findById(id), userId, stale.connectorRequest.id, "approve"), { code: "CONNECTOR_REQUEST_STALE" });
  await Project.updateOne({ _id: id }, { $unset: { customDomain: "", customDomainStatus: "" } });
  const result = await (await api("/google?range=7")).json();
  assert.equal(result.status, "connected");
  assert.equal(result.rows[0].label, "events this weekend");
  assert.deepEqual(result.totals, { clicks: 7, impressions: 80, ctr: 0.0875, position: 3.5 });
  assert.equal(result.rows[0].impressions, 10);
  performanceFixture = "totals-only";
  performanceProperty = "sc-domain:example.test";
  const broadProperty = await (await api("/google?range=7")).json();
  assert.equal(broadProperty.property, performanceProperty);
  assert.equal(broadProperty.totals.impressions, 80);
  assert.deepEqual(broadProperty.rows, []);
  performanceFixture = "empty";
  const emptyPerformance = await (await api("/google?range=7")).json();
  assert.equal(emptyPerformance.status, "connected");
  assert.equal(emptyPerformance.totals, undefined);
  performanceFixture = "complete";
  performanceProperty = site;
  submitted = false;
  await published.file(publishedPrefix + "sitemap.xml").save("<!doctype html><html><body>SPA fallback</body></html>");
  const rejectedSitemap = await api("/google/setup", "POST", { action: "sitemap" });
  assert.equal(rejectedSitemap.status, 409);
  assert.equal((await rejectedSitemap.json()).code, "SEARCH_CONSOLE_INVALID_SITEMAP");
  assert.equal(submitted, false);
  await published.file(publishedPrefix + "sitemap.xml").save("<urlset><url><loc>" + site + "</loc></url></urlset>");
  assert.equal((await api("/google/setup", "POST", { action: "sitemap" })).status, 200);
  const final = await (await api("/scan", "POST", { automatic: false })).json();
  assert.equal(issue(final, "google").impact, "pass");
  await api("/google", "DELETE");
  assert.equal((await (await api("/google?range=7")).json()).status, "disconnected");
  await deleteConnection(project, userId, link.connectionId);
  assert.equal(await SearchConsoleConnection.countDocuments({ _id: link.connectionId }), 0);
  console.log('Local connector integration passed (simulated GitHub, Google and Supabase): deferred project linking, workspace OAuth, encrypted grants, authorization boundaries, agent settings and single-use approvals, project SEO, verification, sitemap submission, URL inspection, scoped search reports, and first-party visitor analytics.');
} finally {
  globalThis.fetch = request;
  server.close();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const bucket of [preview, published]) {
    await bucket.deleteFiles({ force: true });
    await bucket.delete();
  }
}
