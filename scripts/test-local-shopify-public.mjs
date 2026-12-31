// Real local routes/database/crypto; Shopify is stubbed. No external credentials or stores used.
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import mongoose from 'mongoose';

Object.assign(process.env, { BUMP_LOCAL_MODE: 'true', NODE_ENV: 'test', BUMP_LOCAL_CREDENTIAL_KEY: 'ab'.repeat(32),
  SHOPIFY_PUBLIC_APP: 'true', SHOPIFY_CLIENT_ID: 'public-fixture', SHOPIFY_CLIENT_SECRET: 'public-fixture-secret', SHOPIFY_INSTALL_URL: 'https://apps.shopify.com/bump-fixture' });
const { default: Project } = await import('../server/models/ProjectMetadata.mongoose.ts');
const { default: Workspace } = await import('../server/models/Workspace.mongoose.ts');
const { default: Member } = await import('../server/models/WorkspaceMember.mongoose.ts');
const { ProjectShopify, ProjectShopifyGrant } = await import('../server/models/ProjectShopify.mongoose.ts');
const { ShopifyPublicHandoff, ShopifyInstallation, ShopifyWebhookDelivery } = await import('../server/models/ShopifyPublic.mongoose.ts');
const { shopifyPublicCallbackRoutes, shopifyPublicAccountRoutes } = await import('../server/routes/shopifyPublicRoutes.ts');
const { shopifyOAuthRoutes, shopifyProjectRoutes } = await import('../server/routes/shopifyRoutes.ts');
const { shopifyWebhookRoutes } = await import('../server/routes/shopifyWebhookRoutes.ts');
const { processShopifyWebhooks, completeShopifyPrivacyCase } = await import('../server/services/shopify/webhooks.ts');
const { shopifyAppConfiguration } = await import('../server/services/shopify/app-config.ts');
const { requestConnectorLink } = await import('../server/services/connectorLinkRequests.ts');
const { ConnectorLinkRequestModel } = await import('../server/models/ConnectorLinkRequest.mongoose.ts');
const { AgentAction, writeAgentPermissions } = await import('../server/services/agentPermissions.ts');

const db = 'shopify_public_qa_' + randomUUID().replaceAll('-', ''), owner = 'local|owner', stranger = 'local|stranger';
const domain = 'public-test.myshopify.com', id = () => String(new mongoose.Types.ObjectId());
const workspaceId = id(), projectId = id();
const nativeFetch = globalThis.fetch;
let server, exchanges = 0, tokenExpiry = 3600, denyTokenCreation = false;
globalThis.fetch = async (target, init) => {
  const url = new URL(String(target)); if (url.hostname !== domain) return nativeFetch(target, init);
  const body = JSON.parse(init.body);
  if (url.pathname === '/admin/oauth/access_token') {
    exchanges++;
    if (body.code === 'offline') {
      assert.equal(body.expiring, 1);
      return Response.json({ access_token: 'offline-secret', ...(tokenExpiry ? { expires_in: tokenExpiry } : {}), refresh_token: 'never-store-refresh' });
    }
    return Response.json({ access_token: 'online-secret', expires_in: 86400, associated_user: { id: 42 } });
  }
  if (body.query.includes('ShopIdentity')) return Response.json({ data: { shop: { name: 'Public QA Store', myshopifyDomain: domain } } });
  if (body.query.includes('PublicStorefrontTokens')) return Response.json({ data: { shop: { storefrontAccessTokens: { nodes: [] } } } });
  if (body.query.includes('PublicStorefrontToken')) {
    if (denyTokenCreation) return Response.json({ errors: [{ extensions: { code: 'ACCESS_DENIED' } }] });
    return Response.json({ data: { storefrontAccessTokenCreate: { storefrontAccessToken: { accessToken: 'public-storefront' }, userErrors: [] } } });
  }
  throw new Error('Unexpected Shopify fixture request');
};
try {
  const port = process.env.BUMP_SHOPIFY_TEST_MONGO_PORT || '27018';
  if (!/^\d{4,5}$/.test(port)) throw Error('Invalid local test port');
  await mongoose.connect(`mongodb://127.0.0.1:${port}/?directConnection=true`, { dbName: db, serverSelectionTimeoutMS: 4000 });
  await Promise.all([ShopifyPublicHandoff.init(), ShopifyInstallation.init(), ShopifyWebhookDelivery.init(), ProjectShopify.init(), ProjectShopifyGrant.init()]);
  await Workspace.create({ _id: workspaceId, name: 'Public QA', handle: 'public-qa' });
  await Member.create({ workspaceId, userId: owner, role: 'owner' });
  const project = await Project.create({ _id: projectId, workspaceId, userId: owner, creatorId: owner, name: 'Review storefront', status: 'active', projectPath: 'public-qa', aiProjectId: id() });
  const app = express();
  app.use(shopifyWebhookRoutes); app.use(shopifyOAuthRoutes); app.use(shopifyPublicCallbackRoutes); app.use(express.json());
  app.use('/api', (req, res, next) => { if (!req.get('x-test-user')) return res.sendStatus(401); req.userId = req.get('x-test-user'); next(); }, shopifyPublicAccountRoutes);
  app.use('/api/projects/:projectId/shopify', (req, _res, next) => { req.project = project; req.userProjectRole = 'owner'; next(); }, shopifyProjectRoutes);
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port; process.env.BUMP_LOCAL_APP_ORIGIN = origin;
  const sign = params => { const q = new URLSearchParams({ shop: domain, timestamp: String(Math.floor(Date.now() / 1000)), ...params }); q.sort();
    return q + '&hmac=' + createHmac('sha256', process.env.SHOPIFY_CLIENT_SECRET).update(q.toString()).digest('hex'); };
  const api = (path, cookie, user = owner, body, originHeader = origin) => nativeFetch(origin + path, { method: body ? 'POST' : 'GET', redirect: 'manual',
    headers: { ...(cookie ? { cookie } : {}), ...(user ? { 'x-test-user': user } : {}), 'Content-Type': 'application/json', Origin: originHeader }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const connection = '/api/integrations/shopify/connection';
  const restart = await api('/api/integrations/shopify/start', null, null);
  assert.equal(restart.status, 303); assert.equal(restart.headers.get('location'), process.env.SHOPIFY_INSTALL_URL);
  const install = async selectionCookie => {
    const response = await api('/api/integrations/shopify/install?' + sign({}), selectionCookie, null);
    assert.equal(response.status, 303, await response.text());
    assert.match(response.headers.get('set-cookie'), /HttpOnly/);
    return { cookie: response.headers.get('set-cookie').split(';')[0], authorize: new URL(response.headers.get('location')) };
  };
  const finish = async start => {
    const callback = '/api/integrations/shopify/public-callback?' + sign({ code: 'offline', state: start.authorize.searchParams.get('state') });
    assert.equal((await api(callback, undefined, null)).status, 403);
    const response = await api(callback, start.cookie, null);
    assert.equal(response.status, 303, await response.text());
    assert.equal((await api(callback, start.cookie, null)).status, 409);
    const next = new URL(response.headers.get('location'));
    assert.equal(next.searchParams.get('grant_options[]'), 'per-user');
    const done = await api('/api/integrations/shopify/public-callback?' + sign({ code: 'online', state: next.searchParams.get('state') }), start.cookie, null);
    assert.equal(done.status, 303, await done.text()); assert.equal(done.headers.get('location'), origin + '/connect/shopify');
    return start;
  };
  assert.equal((await api('/api/integrations/shopify/install?shop=' + domain, null, null)).status, 403);
  const appConfig = shopifyAppConfiguration('https://builder.example.com', 'prod-public-id', 'Bump AI', true);
  assert.equal(appConfig.auth.redirect_urls[0], 'https://builder.example.com/api/integrations/shopify/public-callback');
  assert.equal(appConfig.webhooks.subscriptions[0].compliance_topics.length, 3);
  assert.equal((await api('/api/projects/' + projectId + '/shopify/authorize', null, owner, { shop: domain, requestId: id() })).status, 409);
  const flow = await finish(await install());
  assert.equal((await api(connection, flow.cookie, null)).status, 401);
  const status = await (await api(connection, flow.cookie)).json();
  assert.deepEqual(status.projects.map(p => p.id), [projectId]);
  assert.ok(!JSON.stringify(status).includes('secret'));
  assert.equal((await api(connection, flow.cookie, stranger, { projectId, csrf: status.csrf })).status, 403);
  assert.equal((await api(connection, flow.cookie, owner, { projectId, csrf: '0'.repeat(64) })).status, 403);
  assert.equal((await api(connection, flow.cookie, owner, { projectId, csrf: status.csrf }, 'https://evil.example')).status, 403);
  await writeAgentPermissions(workspaceId, owner, { shopifyConnect: 'deny' });
  assert.equal((await api(connection, flow.cookie, owner, { projectId, csrf: status.csrf })).status, 403);
  await writeAgentPermissions(workspaceId, owner, { shopifyConnect: 'ask' });
  denyTokenCreation = true;
  assert.equal((await api(connection, flow.cookie, owner, { projectId, csrf: status.csrf })).status, 403);
  assert.equal(await ProjectShopify.countDocuments(), 0, 'Permission failure cannot connect a project');
  denyTokenCreation = false;
  const connected = await api(connection, flow.cookie, owner, { projectId, csrf: status.csrf });
  assert.equal(connected.status, 200, await connected.text());
  assert.equal((await api(connection, flow.cookie, owner, { projectId, csrf: status.csrf })).status, 409);
  const handoff = await ShopifyPublicHandoff.findOne({ phase: 'consumed' }).select('+offline +online').lean();
  assert.equal(handoff.offline, undefined); assert.equal(handoff.online, undefined);
  const grant = await ProjectShopifyGrant.findOne({ projectId }).select('+credential').lean();
  assert.ok(!JSON.stringify(grant).includes('online-secret')); assert.equal(grant.clientId, 'public-fixture');
  assert.equal((await ProjectShopify.findOne({ projectId }).select('+storefrontToken').lean()).storefrontToken, 'public-storefront');
  console.log('PASS cold install OAuth, browser binding, replay, account/project/permission/CSRF checks, token failure and encrypted one-use association');

  tokenExpiry = 0;
  const bad = await install();
  const noExpiry = await api('/api/integrations/shopify/public-callback?' + sign({ code: 'offline', state: bad.authorize.searchParams.get('state') }), bad.cookie, null);
  assert.equal(noExpiry.status, 422); tokenExpiry = 3600;
  const expired = await finish(await install());
  await ShopifyPublicHandoff.updateMany({ phase: 'ready' }, { $set: { expiresAt: new Date(0) } });
  assert.equal((await api(connection, expired.cookie)).status, 409);
  const request = (await requestConnectorLink(project, owner, 'shopify', 'QA', 'existing')).connectorRequest;
  const select = await api('/api/projects/' + projectId + '/shopify/select-store', null, owner, { requestId: request.id });
  const bound = await finish(await install(select.headers.get('set-cookie').split(';')[0]));
  assert.equal((await api(connection, bound.cookie, stranger)).status, 403);
  const boundStatus = await (await api(connection, bound.cookie)).json();
  assert.equal(boundStatus.suggestedProjectId, projectId);
  await ConnectorLinkRequestModel.updateOne({ _id: request.id }, { $set: { status: 'skipped' } });
  assert.equal((await api(connection, bound.cookie, owner, { projectId, csrf: boundStatus.csrf })).status, 409);
  const nextRequest = (await requestConnectorLink(project, owner, 'shopify', 'QA resume', 'existing')).connectorRequest;
  const nextSelection = await api('/api/projects/' + projectId + '/shopify/select-store', null, owner, { requestId: nextRequest.id });
  const nextBound = await finish(await install(nextSelection.headers.get('set-cookie').split(';')[0]));
  const nextStatus = await (await api(connection, nextBound.cookie)).json();
  const competing = await Promise.all([1, 2].map(() => api(connection, nextBound.cookie, owner, { projectId, csrf: nextStatus.csrf })));
  assert.deepEqual(competing.map(response => response.status).sort(), [200, 409]);
  assert.equal((await ConnectorLinkRequestModel.findById(nextRequest.id)).status, 'linked', 'Original builder card can observe the linked result and resume');
  console.log('PASS missing token expiry, expired handoff, hosted project binding and skipped request');

  const webhook = async (topic, { payload, signature, deliveryId = randomUUID(), triggeredAt = new Date().toISOString(), headerDomain = domain } = {}) => {
    const body = JSON.stringify(payload || (topic === 'app/uninstalled' ? { myshopify_domain: domain } : { shop_id: 123, shop_domain: domain, customer: { id: 456, email: 'qa@example.test' } }));
    return nativeFetch(origin + '/api/integrations/shopify/webhooks', { method: 'POST', headers: { 'Content-Type': 'application/json',
      'X-Shopify-Topic': topic, 'X-Shopify-Shop-Domain': headerDomain, 'X-Shopify-Webhook-Id': deliveryId, 'X-Shopify-Triggered-At': triggeredAt,
      'X-Shopify-Hmac-Sha256': signature || createHmac('sha256', process.env.SHOPIFY_CLIENT_SECRET).update(body).digest('base64') }, body });
  };
  assert.equal((await webhook('customers/redact', { signature: 'invalid' })).status, 401);
  assert.equal((await webhook('customers/redact', { signature: 'A'.repeat(43) + '=' })).status, 401);
  assert.equal((await webhook('customers/redact', { headerDomain: 'other.myshopify.com' })).status, 400);
  const duplicateId = randomUUID();
  assert.equal((await webhook('customers/data_request', { deliveryId: duplicateId })).status, 200);
  assert.equal((await webhook('customers/data_request', { deliveryId: duplicateId })).status, 200);
  assert.equal(await ShopifyWebhookDelivery.countDocuments(), 1);
  const createDelivery = ShopifyWebhookDelivery.create;
  ShopifyWebhookDelivery.create = async () => { throw Error('Synthetic database outage'); };
  try { assert.equal((await webhook('customers/redact')).status, 503, 'Database failure must trigger provider retry'); }
  finally { ShopifyWebhookDelivery.create = createDelivery; }
  assert.equal((await webhook('shop/redact', { deliveryId: duplicateId })).status, 409);
  for (const topic of ['customers/redact', 'shop/redact']) assert.equal((await webhook(topic)).status, 200);
  const encryptedCase = await ShopifyWebhookDelivery.findOne({ deliveryId: duplicateId }).select('+payload').lean();
  assert.ok(!JSON.stringify(encryptedCase).includes('qa@example.test'));
  await processShopifyWebhooks();
  assert.equal(await ShopifyWebhookDelivery.countDocuments({ status: 'review' }), 3);
  await assert.rejects(completeShopifyPrivacyCase(String(encryptedCase._id), { operator: 'QA', evidence: 'done', scope: ['connector'] }));
  await assert.rejects(completeShopifyPrivacyCase(String(encryptedCase._id), { operator: 'QA', evidence: 'done', scope: 'connector projects assets logs processors' }));
  await assert.rejects(completeShopifyPrivacyCase(String(encryptedCase._id), null));
  await completeShopifyPrivacyCase(String(encryptedCase._id), { operator: 'local QA only', evidence: 'Synthetic fixture contains no actual customer data; reviewed every listed data location.', scope: ['connector', 'projects', 'assets', 'logs', 'processors'] });
  const completed = await ShopifyWebhookDelivery.findById(encryptedCase._id).select('+payload +receipt').lean();
  assert.equal(completed.status, 'completed'); assert.equal(completed.payload, undefined); assert.ok(completed.receipt);

  const current = await ProjectShopify.findOne({ projectId });
  const action = await AgentAction.create({ projectId, workspaceId, userId: owner, tool: 'shopify_update_product', input: {}, status: 'approved', shopifyConnectionId: String(current._id), expiresAt: new Date(Date.now() + 60_000) });
  const oldOtherProject = id();
  await ProjectShopify.create({ projectId: oldOtherProject, domain, name: 'Separate app', clientId: 'different-app', authorizedAt: new Date(0) });
  assert.equal((await webhook('app/uninstalled', { triggeredAt: '' })).status, 400);
  const uninstallTime = new Date().toISOString();
  assert.equal((await webhook('app/uninstalled', { triggeredAt: uninstallTime })).status, 200);
  await processShopifyWebhooks();
  assert.equal(await ProjectShopify.countDocuments({ projectId }), 0);
  assert.equal(await ProjectShopifyGrant.countDocuments({ projectId }), 0);
  assert.equal((await AgentAction.findById(action._id)).status, 'skipped');
  assert.equal(await ProjectShopify.countDocuments({ projectId: oldOtherProject }), 1);
  const reinstall = await finish(await install());
  const reinstallStatus = await (await api(connection, reinstall.cookie)).json();
  assert.equal((await api(connection, reinstall.cookie, owner, { projectId, csrf: reinstallStatus.csrf })).status, 200);
  await webhook('app/uninstalled', { triggeredAt: uninstallTime }); await processShopifyWebhooks();
  assert.equal(await ProjectShopify.countDocuments({ projectId }), 1, 'Delayed old uninstall cannot delete a new connection');
  console.log('PASS all privacy topics, raw HMAC, duplicate/conflicting events, encrypted durable cases, completion receipts, uninstall/app isolation and reinstall ordering');
} finally {
  globalThis.fetch = nativeFetch;
  if (server) await new Promise(resolve => server.close(resolve));
  if (mongoose.connection.readyState === 1 && mongoose.connection.name === db && /^shopify_public_qa_[a-f0-9]{32}$/.test(db)) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
