// Isolated local integration test. Shopify HTTP is stubbed; no merchant credentials are read.
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, writeFile, readFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import mongoose from 'mongoose';

Object.assign(process.env, { BUMP_LOCAL_MODE: 'true', NODE_ENV: 'test', BUMP_LOCAL_CREDENTIAL_KEY: 'ab'.repeat(32),
  SHOPIFY_CLIENT_ID: 'fixture-app', SHOPIFY_CLIENT_SECRET: 'fixture-secret' });
const { default: Workspace } = await import('../server/models/Workspace.mongoose.ts');
const { default: Member } = await import('../server/models/WorkspaceMember.mongoose.ts');
const { default: Project } = await import('../server/models/ProjectMetadata.mongoose.ts');
const { ProjectShopifyGrant, ProjectShopify, ShopifyAuthorization, ShopifyStoreSelection, ShopifyMerchantApp } = await import('../server/models/ProjectShopify.mongoose.ts');
const { createShopifyTools, shopifyToolInput } = await import('../server/tools/ShopifyTools.ts');
const { requestConnectorLink, connectorLinkDecision } = await import('../server/services/connectorLinkRequests.ts');
const { agentActionDecision, claimAgentAction, requestAgentApproval, writeAgentPermissions } = await import('../server/services/agentPermissions.ts');
const { shopifyProjectRoutes, shopifyWorkspaceRoutes, shopifyOAuthRoutes } = await import('../server/routes/shopifyRoutes.ts');
const { describeRunTool, connectorTimelineResult } = await import('../server/services/runTimeline.ts');
const { shopifyBrowserSource } = await import('../server/services/shopify/storefront.ts');
const { normalizeShopifyDomain } = await import('../server/services/shopify/connection.ts');
const { shopifyInstallUrl } = await import('../server/services/shopify/installation.ts');
const { shopifyAppConfiguration } = await import('../server/services/shopify/app-config.ts');
for (const invalid of ['http://external.example', 'https://example.com/path', 'https://user@example.com', 'https://example.com?secret=x']) {
  assert.throws(() => shopifyAppConfiguration(invalid, 'fixture-app', 'QA'));
}
const id = () => new mongoose.Types.ObjectId().toString();
const workspaceId = id(), projectId = id(), aiId = id(), owner = 'local|shopify-owner', editor = 'local|shopify-editor';
const domain = 'test-store.myshopify.com', publicToken = 'public-fixture-token', adminToken = 'shpat_private-fixture-token';
const secondDomain = 'second-test-store.myshopify.com';
const secondApp = { clientId: 'fixture-store-app', clientSecret: 'fixture-store-secret' };
process.env.SHOPIFY_STORE_APPS = JSON.stringify({ [secondDomain]: secondApp });
const productId = 'gid://shopify/Product/1', variantId = 'gid://shopify/ProductVariant/1';
const products = [
  { title: 'Lavender Test Candle', descriptionHtml: 'A calming lavender-scented soy candle.', vendor: 'Bump QA', productType: 'Candle', publishToStorefront: true, variants: [{ price: '12.00', weight: 0, requiresShipping: true }] },
  { title: 'Cedar Test Candle', descriptionHtml: 'A warm cedar-scented soy candle.', vendor: 'Bump QA', productType: 'Candle', variants: [{ price: '15.00', sku: 'CEDAR-01', requiresShipping: true }] },
];
let server;
const databaseName = 'shopify_qa_' + randomUUID().replaceAll('-', '');
const cliDir = await mkdtemp(join(tmpdir(), 'bump-shopify-preview-'));
const cliPath = join(cliDir, 'cli.mjs');
const cliCalls = join(cliDir, 'calls.jsonl');
const cliMode = join(cliDir, 'mode.txt');
await writeFile(cliMode, 'ok');
await writeFile(cliCalls, '');
await writeFile(cliPath, `
  import { appendFileSync, readFileSync } from 'node:fs';
  const args = process.argv.slice(2);
  appendFileSync(${JSON.stringify(cliCalls)}, JSON.stringify(args) + '\\n');
  const subdomain = ${JSON.stringify(domain)};
  if (args[1] === 'create') {
    console.log(JSON.stringify({ store: { id: '123', subdomain, name: 'QA Preview' } }));
  } else if (args[1] === 'info') {
    const mode = readFileSync(${JSON.stringify(cliMode)}, 'utf8');
    if (mode === 'expired') process.exit(1);
    console.log(JSON.stringify({ type: 'preview', subdomain, saveUrl: 'https://admin.shopify.com/fixture-claim?key=fixture', accessUrl: mode === 'wrong-host' ? 'https://example.com/steal' : 'https://app.shopify.com/auth/preview-store/123?preview_store_auth_token=fixture' }));
  } else if (args[1] === 'execute') {
    console.log(JSON.stringify({data:{shop:{currencyCode:'PKR'},products:{nodes:[],pageInfo:{hasNextPage:false}}}}));
  } else process.exitCode = 1;
`);
const nativeFetch = globalThis.fetch;
const calls = [];
const stored = new Map();
const collectionRows = new Map();
let denyShopify = false, expireSecond = false, variantFailure = '', readinessPlan = 'Basic', setupRequired = false;
let storefrontStatus = 'available';
let appPublication = true, onlineStorePublication = true, publicationResult = 'published';
const onlineStoreId = 'gid://shopify/Publication/3';
globalThis.fetch = async (target, init) => {
  const url = new URL(String(target));
  if (url.hostname !== domain && url.hostname !== secondDomain) return nativeFetch(target, init);
  if (url.pathname === '/api/2026-10/graphql.json') {
    assert.equal(init.headers['X-Shopify-Storefront-Access-Token'], publicToken);
    assert.match(JSON.parse(init.body).query, /query CheckOnlineStore/);
    if (storefrontStatus === 'locked') return Response.json({ errors: [{ message: 'Online Store channel is locked.' }] }, { status: 400 });
    if (storefrontStatus === 'denied') return new Response(null, { status: 403 });
    return Response.json({ data: { products: { nodes: [] } } });
  }
  if (url.pathname === '/admin/oauth/access_token') {
    const exchange = JSON.parse(init.body);
    const expectedApp = url.hostname === secondDomain ? secondApp : { clientId: 'fixture-app', clientSecret: 'fixture-secret' };
    assert.equal(exchange.client_id, expectedApp.clientId);
    assert.equal(exchange.client_secret, expectedApp.clientSecret);
    if (exchange.code === 'bootstrap-code') {
      assert.equal(exchange.expiring, 1, 'Storefront bootstrap must request expiring offline access');
      return Response.json({ access_token: adminToken, expires_in: 3600, refresh_token: 'discard-this-fixture-refresh-token' });
    }
    assert.equal(exchange.expiring, undefined, 'Per-user exchange retains online authorization');
    return Response.json({ access_token: adminToken, expires_in: 86400, associated_user: { id: 42 } });
  }
  assert.equal(init.headers['X-Shopify-Access-Token'], adminToken);
  const { query, variables } = JSON.parse(init.body);
  const action = query.match(/^(?:query|mutation) ([\w]+)/)[1];
  calls.push(action);
  if (denyShopify) return Response.json({ errors: [{ message: adminToken, extensions: { code: 'ACCESS_DENIED' } }] });
  if (action === 'FindCollection') return Response.json({data:{collections:{nodes:[...collectionRows.values()].filter(row=>row.handle===variables.query.slice(7))}}});
  if (action === 'collectionCreate') {
    const row={id:'gid://shopify/Collection/'+(collectionRows.size+1),...variables.input,ruleSet:null};
    collectionRows.set(row.id,row);
    return Response.json({data:{collectionCreate:{collection:row,userErrors:[]}}});
  }
  if (action === 'CollectionMembership') return Response.json({data:{collection:Object.fromEntries(Object.entries(variables).filter(([key])=>key!=='id').map(([key,value])=>[key,collectionRows.get(variables.id).products.includes(value)]))}});
  if (action === 'collectionAddProducts') {
    collectionRows.get(variables.id).products.push(...variables.products);
    return Response.json({data:{collectionAddProducts:{collection:{id:variables.id},userErrors:[]}}});
  }
  if (action === 'ShopifyProduct') return Response.json({data:{shop:{currencyCode:'PKR'},product:[...stored.values()].find(row=>row.id===variables.id)||null}});
  if (action === 'SearchShopifyProducts') return Response.json({data:{products:{nodes:[...stored.values()],pageInfo:{hasNextPage:false}}}});
  if (action === 'ShopifyCollections') return Response.json({data:{collections:{nodes:[...collectionRows.values()],pageInfo:{hasNextPage:false}}}});
  if (action === 'OnlineStorePublication') {
    assert.match(query, /catalogType:APP/);
    const nodes = variables.after
      ? (onlineStorePublication ? [{ id: onlineStoreId, catalog: { apps: { nodes: [{ title: 'Online Store' }] } } }] : [])
      : [{ id: 'gid://shopify/Publication/2', catalog: { apps: { nodes: [{ title: 'Point of Sale' }] } } }];
    return Response.json({ data: { publications: { nodes, pageInfo: { hasNextPage: !variables.after, endCursor: 'next' } } } });
  }
  if (action === 'publishablePublish') {
    assert.equal(variables.publication, appPublication ? 'gid://shopify/Publication/1' : onlineStoreId);
    if (publicationResult === 'denied') return Response.json({ errors: [{ extensions: { code: 'ACCESS_DENIED' } }] });
    return Response.json({ data: { publishablePublish: { publishable: { publishedOnPublication: publicationResult === 'published' }, userErrors: [] } } });
  }
  if (action === 'productSet' && expireSecond && variables.input.title.startsWith('Cedar')) return new Response(null, { status: 401 });
  if (action === 'ProductOptions') return Response.json({data:{product:{options:[{name:'Size'}]}}});
  if (action === 'productVariantsBulkUpdate') {
    const changed = variables.variants[0];
    if (changed.id.endsWith('/2') && variantFailure === 'expired') return new Response(null,{status:401});
    if (changed.id.endsWith('/2') && variantFailure === 'invalid') return Response.json({data:{productVariantsBulkUpdate:{userErrors:[{field:['variants','0','price'],message:'Invalid price'}]}}});
    if (changed.id.endsWith('/2') && variantFailure === 'denied') return Response.json({errors:[{extensions:{code:'ACCESS_DENIED'}}]});
    return Response.json({data:{productVariantsBulkUpdate:{productVariants:[changed],userErrors:[]}}});
  }
  const data = {
    StoreReadiness: { shop: { setupRequired, plan: { publicDisplayName: readinessPlan, partnerDevelopment: false } } },
    ShopIdentity: { shop: { name: 'Shopify QA store', myshopifyDomain: url.hostname } },
    StorefrontPublication: { currentAppInstallation: { publication: appPublication ? { id: 'gid://shopify/Publication/1' } : null } },
    PublicStorefrontTokens: { shop: { storefrontAccessTokens: { nodes: [] } } },
    PublicStorefrontToken: { storefrontAccessTokenCreate: { storefrontAccessToken: { accessToken: publicToken }, userErrors: [] } },
    StoreProducts: { shop: {currencyCode:'PKR'}, products: { nodes: [...stored.values()], pageInfo: { hasNextPage: false } } },
  }[action];
  if (action === 'productSet') {
    const { handle, title, variants } = variables.input;
    const key = handle ?? variables.identifier.id;
    const product = { id: 'gid://shopify/Product/' + (stored.get(key)?.index ?? stored.size + 1), title, handle, variants: { nodes: variants ?? [] }, index: stored.get(key)?.index ?? stored.size + 1 };
    stored.set(key, product);
    return Response.json({ data: { productSet: { product, userErrors: [] } } });
  }
  assert.ok(data, action);
  return Response.json({ data });
};
try {
  const port = process.env.BUMP_SHOPIFY_TEST_MONGO_PORT || '27150';
  if(!/^\d{4,5}$/.test(port)) throw new Error('Invalid local MongoDB port');
  await mongoose.connect('mongodb://127.0.0.1:'+port+'/?directConnection=true', { dbName: databaseName, serverSelectionTimeoutMS: 4000 });
  await Workspace.create({ _id: workspaceId, name: 'Shopify QA', handle: 'shopify-qa' });
  await Member.create([{ workspaceId, userId: owner, role: 'owner' }, { workspaceId, userId: editor, role: 'editor' }]);
  const project = await Project.create({ _id: projectId, workspaceId, creatorId: owner, userId: owner, name: 'Shopify QA', projectPath: 'shopify-qa', aiProjectId: aiId, status: 'active' });
  const secondProject = await Project.create({ workspaceId, creatorId: owner, userId: owner, name: 'Second Shopify QA', projectPath: 'shopify-qa-second', aiProjectId: id(), status: 'active' });
  const app = express();
  app.use(express.json());
  app.use(shopifyOAuthRoutes);
  app.use('/api/projects/:projectId/shopify', (req, _res, next) => {
    req.project = req.params.projectId === String(secondProject._id) ? secondProject : project;
    req.userId = owner; req.userProjectRole = 'owner'; next();
  }, shopifyProjectRoutes);
  app.use('/api/workspaces/:workspaceId/shopify', (req, _res, next) => { req.userId = req.get('x-fixture-user') ?? owner; next(); }, shopifyWorkspaceRoutes);
  app.route('/api/projects/:projectId/connector-links/:id').get(async (req, res) => res.json(await connectorLinkDecision(project, owner, 'owner', req.params.id)));
  app.route('/api/projects/:projectId/agent-actions/:id').get(async (req, res) => res.json(await agentActionDecision(project, owner, req.params.id)))
    .post(async (req, res) => res.json(await agentActionDecision(project, owner, req.params.id, req.body.decision)));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  process.env.BUMP_LOCAL_APP_ORIGIN = origin;
  const tool = (name, args = {}, user = owner) => createShopifyTools('project-' + aiId, user).find(row => row.name === name).execute(args);
  const oauth = async (link, testInvalid = false) => {
    const response = await nativeFetch(origin + '/api/projects/' + projectId + '/shopify/authorize', { method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ shop: domain, requestId: link.id }) });
    assert.equal(response.status, 200);
    const authorize = new URL((await response.json()).url);
    const configuredApp = shopifyAppConfiguration(origin, process.env.SHOPIFY_CLIENT_ID, 'Local QA');
    assert.equal(authorize.searchParams.get('redirect_uri'), configuredApp.auth.redirect_urls[0]);
    assert.equal(authorize.searchParams.get('scope'), configuredApp.access_scopes.scopes);
    assert.ok(configuredApp.access_scopes.scopes.split(',').includes('write_files'));
    assert.equal(configuredApp.application_url, origin + '/api/integrations/shopify/install');
    const bootstrap = authorize.searchParams.get('grant_options[]') !== 'per-user';
    const query = new URLSearchParams({ code: bootstrap ? 'bootstrap-code' : 'fixture-code', shop: domain, state: authorize.searchParams.get('state'),
      timestamp: String(Math.floor(Date.now() / 1000)) });
    query.sort();
    const hmac = createHmac('sha256', process.env.SHOPIFY_CLIENT_SECRET).update(query.toString()).digest('hex');
    const callback = origin + '/api/integrations/shopify/callback?';
    if (testInvalid) assert.equal((await nativeFetch(callback + query + '&hmac=' + '0'.repeat(64), { redirect: 'manual' })).status, 403);
    const result = await nativeFetch(callback + query + '&hmac=' + hmac, { redirect: 'manual' });
    assert.equal(result.status, 303, result.status === 303 ? '' : await result.text());
    assert.equal((await nativeFetch(callback + query + '&hmac=' + hmac, { redirect: 'manual' })).status, 409);
    if (bootstrap) {
      const next = new URL(result.headers.get('location'));
      assert.equal(next.searchParams.get('grant_options[]'),'per-user');
      const second=new URLSearchParams({code:'fixture-code',shop:domain,state:next.searchParams.get('state'),timestamp:String(Math.floor(Date.now()/1000))}); second.sort();
      const signature=createHmac('sha256',process.env.SHOPIFY_CLIENT_SECRET).update(second.toString()).digest('hex');
      const final=await nativeFetch(callback+second+'&hmac='+signature,{redirect:'manual'});
      assert.equal(final.status,303,await final.text());
      assert.match(final.headers.get('location'),/shopify=connected/);
    }
  };
  const savedSecret = process.env.SHOPIFY_CLIENT_SECRET;
  delete process.env.SHOPIFY_CLIENT_SECRET;
  assert.equal((await (await nativeFetch(origin + '/api/workspaces/' + workspaceId + '/shopify')).json()).configured,false);
  assert.equal((await tool('enable_shopify',{})).code,'SHOPIFY_NOT_CONFIGURED');
  process.env.SHOPIFY_CLIENT_SECRET = savedSecret;
  const opened = await tool('enable_shopify', { setup: 'new' });
  assert.equal(opened.connectorRequest.setup, 'new');
  const previewUrl = origin + '/api/projects/' + projectId + '/shopify/preview/' + opened.connectorRequest.id;
  const post = (url, body) => nativeFetch(url, { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
  assert.equal(normalizeShopifyDomain('https://admin.shopify.com/store/test-store/products'), domain);
  assert.equal(normalizeShopifyDomain('https://test-store.myshopify.com/admin'), domain);
  for (const invalid of ['https://evil.test/store/test-store', 'http://admin.shopify.com/store/test-store', 'https://user@admin.shopify.com/store/test-store']) assert.throws(() => normalizeShopifyDomain(invalid));
  delete process.env.SHOPIFY_INSTALL_URL;
  const selectionUrl = origin + '/api/projects/' + projectId + '/shopify/select-store';
  assert.equal((await post(selectionUrl, {requestId:opened.connectorRequest.id})).status,503);
  process.env.SHOPIFY_INSTALL_URL = 'https://admin.shopify.com/?no_redirect=true';
  assert.equal(shopifyInstallUrl(),undefined);
  process.env.SHOPIFY_INSTALL_URL = 'https://apps.shopify.com/bump-fixture';
  const select = await post(selectionUrl, {requestId:opened.connectorRequest.id});
  assert.equal(select.status,200);
  const selectionCookie = select.headers.get('set-cookie');
  assert.match(selectionCookie,/HttpOnly/); assert.match(selectionCookie,/SameSite=Lax/);
  assert.deepEqual(await select.json(),{url:process.env.SHOPIFY_INSTALL_URL});
  const launch = new URLSearchParams({shop:domain,timestamp:String(Math.floor(Date.now()/1000))}); launch.sort();
  const launchSignature = createHmac('sha256',process.env.SHOPIFY_CLIENT_SECRET).update(launch.toString()).digest('hex');
  const launchUrl = origin+'/api/integrations/shopify/install?'+launch+'&hmac='+launchSignature;
  assert.equal((await nativeFetch(launchUrl,{redirect:'manual'})).status,403);
  assert.equal((await nativeFetch(launchUrl.replace(launchSignature,'0'.repeat(64)),{redirect:'manual',headers:{cookie:selectionCookie.split(';')[0]}})).status,403);
  const launched = await nativeFetch(launchUrl,{redirect:'manual',headers:{cookie:selectionCookie.split(';')[0]}});
  assert.equal(launched.status,303,await launched.text());
  assert.equal(new URL(launched.headers.get('location')).hostname,domain);
  assert.equal((await nativeFetch(launchUrl,{redirect:'manual',headers:{cookie:selectionCookie.split(';')[0]}})).status,409);
  const expiredSelection = await post(selectionUrl,{requestId:opened.connectorRequest.id});
  await ShopifyStoreSelection.updateMany({projectId},{$set:{expiresAt:new Date(0)}});
  assert.equal((await nativeFetch(launchUrl,{redirect:'manual',headers:{cookie:expiredSelection.headers.get('set-cookie').split(';')[0]}})).status,409);
  const revokedSelection = await post(selectionUrl,{requestId:opened.connectorRequest.id});
  await Workspace.updateOne({_id:workspaceId},{$set:{shopifyConnectorEnabled:false}});
  assert.equal((await nativeFetch(launchUrl,{redirect:'manual',headers:{cookie:revokedSelection.headers.get('set-cookie').split(';')[0]}})).status,403);
  await Workspace.updateOne({_id:workspaceId},{$set:{shopifyConnectorEnabled:true}});
  await ShopifyAuthorization.deleteMany({projectId});
  delete process.env.SHOPIFY_INSTALL_URL;
  delete process.env.BUMP_SHOPIFY_PREVIEW_CLI;
  assert.deepEqual(await (await nativeFetch(previewUrl)).json(), { available: false, store: null });
  assert.equal((await post(previewUrl, { country: 'PK' })).status, 503);
  process.env.BUMP_SHOPIFY_PREVIEW_CLI = cliPath;
  process.env.BUMP_SHOPIFY_PREVIEW_STATE_DIR = cliDir;
  assert.equal((await post(previewUrl + '/claim', {})).status, 409);
  const createResponses = await Promise.all([post(previewUrl, { country: 'PK' }), post(previewUrl, { country: 'PK' })]);
  for (const response of createResponses) assert.equal(response.status, 200, await response.text());
  const preview = await (await nativeFetch(previewUrl)).json();
  assert.deepEqual(preview, { available: true, store: { status: 'ready', name: 'QA Preview', domain } });
  const claimLink = await post(previewUrl + '/claim', {});
  assert.match(claimLink.headers.get('cache-control'), /no-store/);
  assert.equal((await claimLink.json()).url, 'https://admin.shopify.com/fixture-claim?key=fixture');
  assert.equal((await (await nativeFetch(previewUrl+'/claim-status')).json()).status,'unclaimed');
  const nativePreview = await post(previewUrl+'/native-preview',{});
  assert.match(nativePreview.headers.get('cache-control'),/no-store/);
  assert.match((await nativePreview.json()).url,/^https:\/\/app.shopify.com\/auth\/preview-store\/123\?/);
  await writeFile(cliMode,'wrong-host');
  assert.equal((await post(previewUrl+'/native-preview',{})).status,409);
  await writeFile(cliMode,'expired');
  assert.equal((await (await nativeFetch(previewUrl+'/claim-status')).json()).status,'verification_failed');
  assert.equal((await post(previewUrl+'/native-preview',{})).status,409);
  await writeFile(cliMode,'ok');
  assert.equal((await readFile(cliCalls, 'utf8')).trim().split('\n').filter(row => JSON.parse(row)[1] === 'create').length, 1);
  assert.equal((await post(origin + '/api/projects/' + projectId + '/shopify/authorize', { shop: 'wrong-store', requestId: opened.connectorRequest.id })).status, 409);
  assert.equal((await post(previewUrl + '/connect', {})).status, 200);
  const { readShopifyClaimStatus, getShopifyNativePreviewUrl } = await import('../server/services/shopify/preview.ts');
  await Workspace.updateOne({_id:workspaceId},{$set:{shopifyConnectorEnabled:false}});
  await assert.rejects(readShopifyClaimStatus(project,owner),/disabled/);
  await assert.rejects(getShopifyNativePreviewUrl(project,owner),/disabled/);
  await Workspace.updateOne({_id:workspaceId},{$set:{shopifyConnectorEnabled:true}});
  assert.equal((await tool('shopify_connection_status',{id:opened.connectorRequest.id})).newStore,true);
  assert.equal((await tool('shopify_list_products',{},editor)).success,true,'Project editors can edit an unclaimed store through its isolated profile');
  assert.equal((await tool('shopify_get_storefront_token')).code,'SHOPIFY_PREVIEW_STOREFRONT_UNAVAILABLE');
  const cliCallsBeforeReadiness = await readFile(cliCalls, 'utf8');
  const previewReady = await (await nativeFetch(origin + '/api/projects/' + projectId + '/shopify/readiness')).json();
  assert.equal(previewReady.connectionMode, 'preview');
  assert.equal(previewReady.planNeedsAttention, false);
  assert.equal(previewReady.onlineStoreLocked, null);
  assert.equal(previewReady.checkoutVerified, false);
  assert.match(previewReady.message, /does not provide Bump storefront or cart access/);
  assert.match(previewReady.guidance, /paid plan does not grant app installation permission/);
  const previewToolReady = await tool('shopify_check_readiness');
  assert.equal(previewToolReady.connectionMode, 'preview');
  assert.equal(await readFile(cliCalls, 'utf8'), cliCallsBeforeReadiness, 'Preview capability guidance must not require merchant billing access');
  const previewTimeline = connectorTimelineResult('shopify_check_readiness', previewToolReady, describeRunTool('shopify_check_readiness', {}).detail);
  assert.match(previewTimeline.text, /does not provide Bump storefront or cart access/);
  assert.equal((await post(origin + '/api/projects/' + projectId + '/shopify/claim',{})).status,200);
  const previewApproval = await requestAgentApproval(project,owner,'shopify_update_products',{products:[{productId,title:'changed'}]},'shopifyUpdateProduct');
  await agentActionDecision(project,owner,previewApproval.connectorRequest.id,'approve');
  const merchantLink=await tool('shopify_connect_store');
  await oauth(merchantLink.connectorRequest, true);
  assert.equal((await (await nativeFetch(origin+'/api/projects/'+projectId+'/shopify/claim-status')).json()).status,'connected');
  await assert.rejects(claimAgentAction(project,owner,previewApproval.connectorRequest.id),/connection changed/);
  assert.equal(await ShopifyAuthorization.countDocuments({projectId}), 0, 'Both OAuth nonces and bootstrap credential must be consumed');
  const connected = await tool('shopify_connection_status', { id: merchantLink.connectorRequest.id });
  assert.equal(connected.newStore, false);
  assert.equal((await tool('shopify_connection_status', { id: opened.connectorRequest.id })).success, false);
  assert.deepEqual((await (await nativeFetch(origin+'/api/projects/'+projectId+'/shopify/stores')).json()).stores,[{domain,name:'Shopify QA store'}]);
  const grant = await ProjectShopifyGrant.findOne({ projectId, userId: owner }).select('+credential').lean();
  assert.ok(grant.credential.ciphertext);
  assert.doesNotMatch(JSON.stringify(grant), /private-fixture-token/);
  assert.equal((await tool('shopify_list_products', {}, editor)).status, 'awaiting_user');
  assert.equal((await tool('shopify_check_readiness', {}, editor)).status, 'awaiting_user');
  const readinessUrl = origin + '/api/projects/' + projectId + '/shopify/readiness';
  const ready = await (await nativeFetch(readinessUrl)).json();
  assert.equal(ready.connectionMode, 'merchant');
  assert.equal(ready.checkoutVerified, false);
  assert.equal(ready.planNeedsAttention, false);
  assert.equal(ready.onlineStoreLocked, false);
  assert.match(ready.message, /Checkout still needs verification/);
  const readinessTimeline = connectorTimelineResult('shopify_check_readiness', { success: true, ...ready }, describeRunTool('shopify_check_readiness', {}).detail);
  assert.equal(readinessTimeline.state, 'succeeded');
  assert.match(readinessTimeline.text, /Checkout still needs verification/);
  assert.equal(describeRunTool('shopify_check_readiness', {}).label, 'Checked Shopify setup');
  for (const plan of ['Trial', 'Paused', 'Inactive']) {
    readinessPlan = plan;
    assert.equal((await tool('shopify_check_readiness')).planNeedsAttention, true);
  }
  readinessPlan = 'Trial'; storefrontStatus = 'locked';
  const lockedTrial = await tool('shopify_check_readiness');
  assert.equal(lockedTrial.onlineStoreLocked, true);
  assert.match(lockedTrial.message, /choose a paid plan/i);
  readinessPlan = 'Basic';
  const lockedPaid = await (await nativeFetch(readinessUrl)).json();
  assert.equal(lockedPaid.onlineStoreLocked, true);
  assert.doesNotMatch(lockedPaid.message, /choose a paid plan/i);
  storefrontStatus = 'denied';
  const unknown = await (await nativeFetch(readinessUrl)).json();
  assert.equal(unknown.onlineStoreLocked, null);
  assert.doesNotMatch(unknown.message, /channel is locked|choose a paid plan/i);
  storefrontStatus = 'available';
  readinessPlan = 'Basic'; setupRequired = true;
  assert.match((await tool('shopify_check_readiness')).message, /outstanding store setup/);
  setupRequired = false;
  denyShopify = true;
  assert.equal((await nativeFetch(readinessUrl)).status, 403);
  assert.equal((await tool('shopify_check_readiness')).code, 'SHOPIFY_PERMISSION_DENIED');
  denyShopify = false;

  const args = { products, requestId: randomUUID() };
  const approval = await requestAgentApproval(project, owner, 'shopify_create_products', shopifyToolInput('shopify_create_products', args), 'shopifyCreateProduct');
  await writeAgentPermissions(workspaceId, owner, { shopifyCreateProduct: 'deny' });
  await assert.rejects(agentActionDecision(project, owner, approval.connectorRequest.id, 'approve'));
  await writeAgentPermissions(workspaceId, owner, { shopifyCreateProduct: 'ask' });
  assert.equal((await agentActionDecision(project, owner, approval.connectorRequest.id, 'approve')).status, 'approved');
  const claimed = await claimAgentAction(project, owner, approval.connectorRequest.id);
  expireSecond = true;
  const partial = await tool(claimed.tool, claimed.input);
  assert.equal((await nativeFetch(readinessUrl)).status, 401, 'Expired grants cannot fall back to another actor');
  await claimed.finish(true);
  assert.equal(partial.failedIndex, 1);
  assert.equal(partial.results[0].success, true);
  assert.equal(partial.status, 'awaiting_user');
  assert.equal(stored.size, 1);
  await oauth(partial.connectorRequest);
  expireSecond = false;
  const checkpoint = (await tool('shopify_connection_status', { id: partial.connectorRequest.id })).checkpoint;
  assert.equal(checkpoint.completed, 1);
  assert.deepEqual(checkpoint.input.products, [products[1]]);
  assert.equal((await tool(checkpoint.tool, checkpoint.input)).success, true);
  const created = await tool(claimed.tool, claimed.input);
  assert.equal(created.success, true);
  assert.equal(stored.size, 2);
  assert.equal(created.results[0].result.storefrontAvailable, true);
  assert.equal(created.results[1].result.storefrontAvailable, undefined);
  assert.match(JSON.stringify(approval.connectorRequest.shopifyFields), /Lavender Test Candle/);
  appPublication = false;
  const publishArgs = { requestId: randomUUID(), products: [{ ...products[0], title: 'Online Store Test Candle' }, { ...products[0], title: 'Online Store Test Candle 2' }] };
  onlineStorePublication = false;
  const noPublication = await tool('shopify_create_products', publishArgs);
  assert.equal(noPublication.success, false);
  assert.match(noPublication.error, /no Online Store publication/);
  assert.equal(stored.size, 2);
  onlineStorePublication = true;
  publicationResult = 'denied';
  const rejectedPublication = await tool('shopify_create_products', publishArgs);
  assert.equal(rejectedPublication.code, 'SHOPIFY_PERMISSION_DENIED');
  assert.equal(rejectedPublication.results.length, 1);
  assert.equal(rejectedPublication.results[0].result.storefrontAvailable, false);
  assert.equal(stored.size, 3);
  const savedProduct = rejectedPublication.results[0].result.product.id;
  publicationResult = 'unconfirmed';
  const unconfirmed = await tool('shopify_create_products', publishArgs);
  assert.equal(unconfirmed.success, false);
  assert.match(unconfirmed.error, /did not confirm publication/);
  assert.equal(stored.size, 4);
  publicationResult = 'published';
  const from = calls.length;
  const published = await tool('shopify_create_products', publishArgs);
  assert.equal(published.success, true);
  assert.equal(published.results[0].result.product.id, savedProduct);
  assert.ok(published.results.every(row => row.result.storefrontAvailable));
  assert.equal(stored.size, 4);
  assert.equal(calls.slice(from).filter(call => call === 'StorefrontPublication').length, 1);
  assert.equal(calls.slice(from).filter(call => call === 'OnlineStorePublication').length, 2);
  console.log('PASS Shopify Online Store publication discovery, permission denial, unconfirmed publication and duplicate-free retry');
  await assert.rejects(claimAgentAction(project, owner, approval.connectorRequest.id));
  denyShopify = true;
  const denied = await tool('shopify_list_products');
  assert.match(denied.error, /lacks permission/);
  assert.doesNotMatch(JSON.stringify(denied), /private-fixture-token/);
  denyShopify = false;
  const fetchedDomain = await tool('shopify_get_shop_domain');
  const fetchedToken = await tool('shopify_get_storefront_token');
  const helper = await tool('shopify_setup_storefront');
  assert.equal(fetchedDomain.domain, domain);
  assert.deepEqual(fetchedToken, { success: true, domain });
  assert.match(helper.source, /public-fixture-token/);
  assert.doesNotMatch(helper.source, /private-fixture-token/);
  assert.equal(calls.filter(call => call === 'PublicStorefrontToken').length, 1);
  assert.equal((await tool('shopify_setup_storefront',{},editor)).success,true);
  const edits=[1,2,3].map(n=>({variantId:'gid://shopify/ProductVariant/'+n,variant:{price:'18.00'}}));
  for(const [name,input] of [
    ['shopify_update_products',{products:[{productId,title:'A'},{productId,title:'B'}]}],
    ['shopify_delete_products',{productIds:[productId,productId]}],
    ['shopify_update_variant',{productId,variants:[edits[0],edits[0]]}],
    ['shopify_delete_variant',{productId,variantIds:[variantId,variantId]}],
  ]) assert.throws(()=>shopifyToolInput(name,input));
  variantFailure='invalid';
  const partialVariants=await tool('shopify_update_variant',{productId,variants:edits});
  assert.deepEqual(partialVariants.results.map(row=>row.success),[true,false,true]);
  variantFailure='denied';
  const revoked=await tool('shopify_update_variant',{productId,variants:edits});
  assert.equal(revoked.status,'blocked');
  assert.equal(revoked.code,'SHOPIFY_PERMISSION_DENIED');
  assert.equal(revoked.results.length,2);
  variantFailure='expired';
  const expired=await tool('shopify_update_variant',{productId,variants:edits});
  assert.equal(expired.status,'awaiting_user');
  assert.equal(expired.results.length,2);
  await oauth(expired.connectorRequest);
  variantFailure='';
  const resumed=(await tool('shopify_connection_status',{id:expired.connectorRequest.id})).checkpoint;
  assert.deepEqual(resumed.input.variants,edits.slice(1));
  assert.equal((await tool(resumed.tool,resumed.input)).success,true);
  const collections=[{title:'Vitamins',handle:'qa-vitamins',productIds:[productId],publishToStorefront:true,seo:{title:'Demo Vitamins'}},{title:'Minerals',handle:'qa-minerals',productIds:[]}];
  assert.equal((await tool('shopify_create_collections',{collections})).success,true);
  assert.equal((await tool('shopify_create_collections',{collections})).success,true);
  assert.equal(collectionRows.size,2,'Collection retries reuse the same handles');
  assert.equal((await tool('shopify_list_collections')).success,true);
  assert.equal((await tool('shopify_search_products',{query:'title:Lavender'})).success,true);
  assert.equal((await tool('shopify_get_product',{productId})).success,true);
  assert.equal((await tool('shopify_get_product',{productId:'gid://shopify/Product/99999'})).success,false);
  console.log('PASS pre-claim catalog session, post-claim approval invalidation, store suggestions, product lookup and collection retry');

  const secondProjectId = String(secondProject._id);
  const secondProjectPath = origin + '/api/projects/' + secondProjectId + '/shopify';
  const { connectorRequest: secondLink } = await requestConnectorLink(secondProject, owner, 'shopify', 'Connect second test store', 'existing');
  const openSecondStore = async () => {
    const response = await post(secondProjectPath + '/authorize', { shop: secondDomain, requestId: secondLink.id });
    assert.equal(response.status, 200, response.status === 200 ? '' : await response.text());
    const url = new URL((await response.json()).url);
    assert.equal(url.hostname, secondDomain);
    assert.equal(url.searchParams.get('client_id'), secondApp.clientId);
    return url;
  };
  const abandoned = await openSecondStore();
  const retry = await openSecondStore();
  assert.notEqual(retry.searchParams.get('state'), abandoned.searchParams.get('state'));
  const finishSecondStore = (url, code, secret = secondApp.clientSecret) => {
    const query = new URLSearchParams({ code, shop: secondDomain, state: url.searchParams.get('state'), timestamp: String(Math.floor(Date.now() / 1000)) });
    query.sort();
    const signature = createHmac('sha256', secret).update(query.toString()).digest('hex');
    return nativeFetch(origin + '/api/integrations/shopify/callback?' + query + '&hmac=' + signature, { redirect: 'manual' });
  };
  assert.equal((await finishSecondStore(retry, 'bootstrap-code', 'fixture-secret')).status, 403);
  const bootstrap = await finishSecondStore(retry, 'bootstrap-code');
  assert.equal(bootstrap.status, 303);
  const perUser = new URL(bootstrap.headers.get('location'));
  assert.equal(perUser.searchParams.get('client_id'), secondApp.clientId);
  assert.equal(perUser.searchParams.get('grant_options[]'), 'per-user');
  const linked = await finishSecondStore(perUser, 'fixture-code');
  assert.equal(linked.status, 303, linked.status === 303 ? '' : await linked.text());
  assert.match(linked.headers.get('location'), /shopify=connected/);
  assert.equal((await ProjectShopify.findOne({ projectId: secondProjectId }).lean()).clientId, secondApp.clientId);
  assert.equal((await ProjectShopifyGrant.findOne({ projectId: secondProjectId, userId: owner }).lean()).clientId, secondApp.clientId);
  const { shopifySession } = await import('../server/services/shopify/connection.ts');
  assert.equal((await shopifySession(secondProjectId, owner)).store.domain, secondDomain);
  assert.equal((await shopifySession(projectId, owner)).store.domain, domain);
  assert.equal((await finishSecondStore(abandoned, 'bootstrap-code')).status, 409);
  console.log('PASS generic store-specific app selection, stale authorization retry, HMAC isolation and existing primary grants');

  process.env.SHOPIFY_MERCHANT_APPS = 'true';
  delete process.env.SHOPIFY_CLIENT_ID;
  delete process.env.SHOPIFY_CLIENT_SECRET;
  const appsUrl = origin + '/api/workspaces/' + workspaceId + '/shopify/apps';
  const merchantInput = { domain: secondDomain, ...secondApp };
  const saveApp = (url, input, actor = owner, requestOrigin = origin) => nativeFetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: requestOrigin, 'x-fixture-user': actor }, body: JSON.stringify(input),
  });
  assert.equal((await saveApp(appsUrl, merchantInput, editor)).status, 403);
  assert.equal((await saveApp(appsUrl, merchantInput, owner, 'https://unrelated.example')).status, 403);
  const saved = await saveApp(appsUrl, merchantInput);
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { domain: secondDomain, clientId: secondApp.clientId });
  const row = await ShopifyMerchantApp.findOne({ workspaceId }).select('+credential').lean();
  assert.ok(row.credential.wrappedDek);
  assert.doesNotMatch(JSON.stringify(row), new RegExp(secondApp.clientSecret));
  const otherWorkspace = id();
  await Workspace.create({ _id: otherWorkspace, name: 'Independent Shopify QA', handle: 'shopify-other-qa' });
  const otherAppsUrl = origin + '/api/workspaces/' + otherWorkspace + '/shopify/apps';
  assert.equal((await nativeFetch(otherAppsUrl)).status, 403);
  const otherOwner = 'local|shopify-other-owner';
  await Member.create({ workspaceId: otherWorkspace, userId: otherOwner, role: 'owner' });
  const otherSecret = 'fixture-different-workspace-secret';
  assert.equal((await saveApp(otherAppsUrl, { ...merchantInput, clientSecret: otherSecret }, otherOwner)).status, 200);
  assert.equal((await (await nativeFetch(appsUrl)).json()).length, 1);
  assert.equal((await saveApp(appsUrl, { ...merchantInput, clientId: 'replacement-app-id' })).status, 200);
  assert.equal((await saveApp(appsUrl, merchantInput)).status, 200);
  assert.equal((await post(secondProjectPath + '/disconnect', { confirmation: 'DISCONNECT' })).status, 200);
  const { connectorRequest: workspaceAppLink } = await requestConnectorLink(secondProject, owner, 'shopify', 'Connect workspace Shopify app', 'existing');
  assert.equal((await post(secondProjectPath + '/authorize', { shop: domain, requestId: workspaceAppLink.id })).status, 409);
  const suggested = await (await nativeFetch(secondProjectPath + '/stores')).json();
  assert.ok(suggested.stores.some(store => store.domain === secondDomain));
  assert.doesNotMatch(JSON.stringify(suggested), new RegExp(secondApp.clientSecret));
  const openedWorkspaceApp = await post(secondProjectPath + '/authorize', { shop: secondDomain, requestId: workspaceAppLink.id });
  assert.equal(openedWorkspaceApp.status, 200);
  const merchantAuth = new URL((await openedWorkspaceApp.json()).url);
  assert.equal((await finishSecondStore(merchantAuth, 'bootstrap-code', otherSecret)).status, 403);
  const merchantBootstrap = await finishSecondStore(merchantAuth, 'bootstrap-code');
  assert.equal(merchantBootstrap.status, 303);
  const merchantConnected = await finishSecondStore(new URL(merchantBootstrap.headers.get('location')), 'fixture-code');
  assert.equal(merchantConnected.status, 303, merchantConnected.status === 303 ? '' : await merchantConnected.text());
  assert.equal((await shopifySession(secondProjectId, owner)).store.domain, secondDomain);
  console.log('PASS merchant app save, encrypted storage, workspace access, cross-workspace HMAC rejection and two-stage OAuth without a shared app');

  await Workspace.updateOne({_id:workspaceId},{$set:{shopifyConnectorEnabled:false}});
  assert.equal((await tool('shopify_list_products')).code,'SHOPIFY_PERMISSION_DENIED');
  console.log('PASS unavailable configuration, revoked permissions, duplicate IDs, partial variant failure and expiry resume');
  console.log('PASS signed OAuth, per-user access, encrypted credential, one-time approval, denial, batch checkpoint and retry, Storefront token');
  console.log('PASS local preview provisioning, concurrent create, claim URL, and bound-store authorization');
  console.log('PASS Shopify admin addresses, hosted selection HMAC/cookie/replay, native preview allowlist, claim verification failure and recovery');


} finally {
  globalThis.fetch = nativeFetch;
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  if (mongoose.connection.readyState === 1 && mongoose.connection.name === databaseName && /^shopify_qa_[a-f0-9]{32}$/.test(databaseName)) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await unlink(cliPath);
  await unlink(cliCalls);
  await unlink(cliMode);
  for (const folder of ['roaming', 'local', 'config', 'cache', 'data']) {
    await rmdir(join(cliDir, folder)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(join(cliDir, projectId, folder)).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
  await rmdir(join(cliDir, projectId)).catch(error => { if (error.code !== 'ENOENT') throw error; });
  await rmdir(cliDir);
}
