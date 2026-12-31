import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import Workspace from '../../models/Workspace.mongoose.js';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';
import ProjectMetadata, { type IProjectMetadata } from '../../models/ProjectMetadata.mongoose.js';
import { ConnectorLinkRequestModel } from '../../models/ConnectorLinkRequest.mongoose.js';
import { ProjectShopify, ProjectShopifyGrant, ProjectShopifyPreview, ShopifyAuthorization, ShopifyStoreSelection } from '../../models/ProjectShopify.mongoose.js';
import { AppDatabaseError } from '../app-database/config.js';
import { platformOrigin } from '../app-auth/policy.js';
import { credentialAad, EnvelopeEncryptionService } from '../credentials/EnvelopeEncryptionService.js';
import { readAgentPermissions } from '../agentPermissions.js';
import { checkProjectAccess } from '../../utils/workspaceUtils.js';
import { isLocalMode } from '../../local/config.js';
import { shopifyDomain, type ShopifyState } from '../../../src/lib/builder/shopify.js';
import { shopifyApiVersion, shopifyCallbackPath, shopifyScopes } from './app-config.js';
import { listShopifyMerchantApps, shopifyMerchantApp, shopifyMerchantAppsEnabled } from './merchant-apps.js';

export const shopifyVersion = shopifyApiVersion;
export { shopifyCallbackPath };
export const shopifyFail = (message: string, status = 400) => new AppDatabaseError(message, 'SHOPIFY_CONNECTOR', status);
export const shopifyConfigured = () => Boolean((shopifyMerchantAppsEnabled() || process.env.SHOPIFY_CLIENT_ID?.trim() && process.env.SHOPIFY_CLIENT_SECRET?.trim()) &&
  (isLocalMode() ? process.env.BUMP_LOCAL_CREDENTIAL_KEY?.trim() : process.env.CREDENTIAL_KMS_KEY_NAME?.trim()));
export const shopifySetupUnavailable = 'Shopify connection setup is unavailable. Contact Bump support to finish enabling Shopify, then try again.';
export const shopifyEnabled = async (workspaceId: string) =>
  Boolean(await Workspace.exists({ _id: workspaceId, shopifyConnectorEnabled: { $ne: false } }));
export const shopifyManager = (role?: string) => role === 'owner' || role === 'admin';
export async function requireShopify(workspaceId: string) {
  if (!await shopifyEnabled(workspaceId)) throw shopifyFail('Shopify is disabled for this workspace.', 403);
  if (!shopifyConfigured()) throw new AppDatabaseError(shopifySetupUnavailable, 'SHOPIFY_NOT_CONFIGURED', 503);
}
export async function shopifyWorkspaceAccess(workspaceId: string, userId: string) {
  if (!/^[a-f0-9]{24}$/.test(workspaceId)) throw shopifyFail('Workspace not found.', 404);
  const member = await WorkspaceMember.findOne({ workspaceId, userId }).select('role').lean();
  if (!member) throw shopifyFail('Workspace membership is required.', 403);
  return shopifyManager(member.role);
}
export function shopifyError(error: unknown) {
  if (error instanceof AppDatabaseError) return error;
  if (error instanceof z.ZodError) return shopifyFail('Check the Shopify fields and try again.');
  if ((error as { code?: number })?.code === 11000) return shopifyFail('The Shopify connection changed. Refresh and try again.', 409);
  return shopifyFail('Shopify is temporarily unavailable. Try again.', 503);
}
export function normalizeShopifyDomain(value: string) {
  let domain = value.trim().toLowerCase();
  if (/^https?:\/\//.test(domain)) {
    try {
      const url = new URL(domain);
      if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error();
      if (url.hostname === 'admin.shopify.com') {
        const match = /^\/store\/([a-z0-9][a-z0-9-]{0,61})(?:\/|$)/.exec(url.pathname);
        if (!match) throw new Error();
        domain = match[1];
      } else if (shopifyDomain.test(url.hostname)) domain = url.hostname;
      else throw new Error();
    } catch { throw shopifyFail('Enter a Shopify admin URL or the store’s myshopify.com domain.'); }
  }
  const qualified = domain.includes('.') ? domain : domain + '.myshopify.com';
  if (!shopifyDomain.test(qualified)) throw shopifyFail('Enter the store’s myshopify.com domain.');
  return qualified;
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const aad = (projectId: string, userId: string, domain: string) => credentialAad({
  environment: process.env.BUMPAI_ENVIRONMENT || (isLocalMode() ? 'local' : 'default'),
  provider: 'shopify', userId, credentialId: projectId + ':' + domain,
});
export async function requireAuthorizationPermission(workspaceId: string, userId: string) {
  await requireShopify(workspaceId);
  const permissions = await readAgentPermissions(workspaceId, userId, false);
  if (permissions.enableShopify === 'deny' || permissions.shopifyConnect === 'deny')
    throw shopifyFail('Shopify authorization is set to Never allow in connector permissions.', 403);
}

/** Suggestions are metadata from accessible projects. Selecting one still requires fresh per-user OAuth. */
export async function knownShopifyStores(project: IProjectMetadata, userId: string) {
  const workspaceId = String(project.workspaceId);
  await requireAuthorizationPermission(workspaceId, userId);
  const merchantApps = shopifyMerchantAppsEnabled();
  const member = merchantApps ? await WorkspaceMember.findOne({ workspaceId, userId }).select('role').lean() : null;
  const candidates = await ProjectMetadata.find({ workspaceId: project.workspaceId, status: { $ne: 'deleted' } }).sort({ updatedAt: -1 }).limit(100);
  const stores = new Map<string, { domain: string; name: string }>();
  for (const candidate of candidates) {
    if (!(await checkProjectAccess(candidate, userId)).hasAccess) continue;
    const store = await ProjectShopify.findOne({ projectId: String(candidate._id), lifecycle: { $ne: 'preview' } }).select('domain name').lean();
    if (store) stores.set(store.domain, { domain: store.domain, name: store.name });
  }
  if (member) {
    for (const { domain } of await listShopifyMerchantApps(workspaceId)) {
      if (!stores.has(domain)) stores.set(domain, { domain, name: domain.slice(0, -'.myshopify.com'.length) });
    }
  }
  const current = await ProjectShopify.findOne({ projectId: String(project._id) }).select('domain name').lean();
  const { shopifyInstallUrl } = await import('./installation.js');
  return { stores: [...stores.values()].sort((a, b) => a.name.localeCompare(b.name)),
    currentStore: current ? { domain: current.domain, name: current.name } : null, hostedSelection: !merchantApps && Boolean(shopifyInstallUrl()),
    publicInstall: process.env.SHOPIFY_PUBLIC_APP === 'true', merchantApps,
    merchantAppWorkspaceId: shopifyManager(member?.role) ? workspaceId : undefined };
}
const active = () => ({ $gt: new Date() });
const pending = (projectId: string, userId: string, requestId: string) => ({
  _id: requestId, projectId, userId, connector: 'shopify' as const, status: 'pending' as const, expiresAt: active(),
});
const storeAppsSchema = z.record(z.string().regex(shopifyDomain), z.strictObject({
  clientId: z.string().trim().min(1), clientSecret: z.string().trim().min(1),
}));
async function authorizationApp(domain: string, workspaceId?: string) {
  if (shopifyMerchantAppsEnabled()) {
    const app = workspaceId && await shopifyMerchantApp(workspaceId, domain);
    if (!app) throw shopifyFail('Save this store’s Shopify app under Settings → Connectors → Shopify, then try again.', 409);
    return app;
  }
  const primary = { clientId: process.env.SHOPIFY_CLIENT_ID!.trim(), clientSecret: process.env.SHOPIFY_CLIENT_SECRET!.trim() };
  const raw = process.env.SHOPIFY_STORE_APPS;
  if (!raw || process.env.SHOPIFY_PUBLIC_APP === 'true') return primary;
  try {
    return storeAppsSchema.parse(JSON.parse(raw))[domain] ?? primary;
  } catch {
    throw shopifyFail('Shopify store app configuration is unavailable. Contact Bump support.', 503);
  }
}

function shopifyGrantFilter(clientId?: string | null) {
  if (process.env.SHOPIFY_PUBLIC_APP === 'true') return { clientId: process.env.SHOPIFY_CLIENT_ID };
  return { clientId: clientId ?? null };
}

function authorizationUrl(domain: string, state: string, phase: 'bootstrap' | 'user', clientId: string) {
  const url = new URL('https://' + domain + '/admin/oauth/authorize');
  url.search = new URLSearchParams({ client_id: clientId, scope: shopifyScopes.join(','), redirect_uri: platformOrigin() + shopifyCallbackPath,
    state, ...(phase === 'user' ? { 'grant_options[]': 'per-user' } : {}) }).toString();
  return url.href;
}

export async function shopifyState(project: IProjectMetadata, userId: string, canManage: boolean): Promise<ShopifyState> {
  const projectId = String(project._id);
  const [enabled, row] = await Promise.all([shopifyEnabled(String(project.workspaceId)), ProjectShopify.findOne({ projectId }).lean()]);
  const needsAuthorization = Boolean(row && row.lifecycle !== 'preview' && !await ProjectShopifyGrant.exists({ projectId, userId, domain: row.domain, expiresAt: active(),
    ...shopifyGrantFilter(row.clientId) }));
  return { enabled, configured: shopifyConfigured(), canManage, needsAuthorization, store: row ?
    { domain: row.domain, name: row.name, adminUrl: 'https://' + row.domain + '/admin', lifecycle: row.lifecycle ?? 'merchant' } : null };
}

export async function beginShopifyAuthorization(project: IProjectMetadata, userId: string, input: unknown) {
  await requireAuthorizationPermission(String(project.workspaceId), userId);
  const { shop, requestId } = z.strictObject({ shop: z.string().max(500), requestId: z.string().regex(/^[a-f0-9]{24}$/) }).parse(input);
  const projectId = String(project._id), domain = normalizeShopifyDomain(shop);
  const request = await ConnectorLinkRequestModel.findOne(pending(projectId, userId, requestId)).select('setup').lean();
  if (!request) throw shopifyFail('This Shopify connection request has expired.', 409);
  if (request.setup === 'new') {
    const preview = await ProjectShopifyPreview.findOne({ projectId, status: 'ready' }).select('domain').lean();
    if (preview && preview.domain !== domain) throw shopifyFail('Connect the Shopify store created for this project.', 409);
  }
  const app = await authorizationApp(domain, String(project.workspaceId));
  const linked = await ProjectShopify.findOne({ projectId }).select('domain clientId lifecycle +storefrontToken').lean();
  if (linked && linked.domain !== domain) throw shopifyFail('Disconnect the current store before connecting a different Shopify store.', 409);
  if (linked && linked.lifecycle !== 'preview' && (linked.clientId ?? process.env.SHOPIFY_CLIENT_ID?.trim()) !== app.clientId)
    throw shopifyFail('This store is linked through another Shopify app. Disconnect it before connecting again.', 409);
  const state = randomBytes(32).toString('hex');
  const phase = linked?.storefrontToken ? 'user' : 'bootstrap';
  const workspaceId = shopifyMerchantAppsEnabled() ? String(project.workspaceId) : undefined;
  await ShopifyAuthorization.create({ stateHash: hash(state), projectId, userId, requestId, domain, phase, clientId: app.clientId, workspaceId, expiresAt: new Date(Date.now() + 15 * 60_000) });
  return { url: authorizationUrl(domain, state, phase, app.clientId) };
}

export function verifyShopifyCallback(query: URLSearchParams, secret: string) {
  const hmac = query.get('hmac');
  if (!hmac || !/^[a-f0-9]{64}$/.test(hmac)) return false;
  const params = new URLSearchParams(query);
  if ([...params.keys()].some(key => params.getAll(key).length !== 1)) return false;
  params.delete('hmac');
  params.sort();
  const message = [...params].map(([key, value]) => key + '=' + value).join('&');
  return timingSafeEqual(createHmac('sha256', secret).update(message).digest(), Buffer.from(hmac, 'hex'));
}

export async function finishShopifyAuthorization(query: URLSearchParams): Promise<{ authorizeUrl: string } | { projectId: string }> {
  const callbackDomain = query.get('shop') ?? '';
  if (!shopifyConfigured() || !shopifyDomain.test(callbackDomain))
    throw shopifyFail('Shopify authorization could not be verified.', 403);
  const { code, shop, state, timestamp } = z.object({
    code: z.string().min(1).max(256), shop: z.string().regex(shopifyDomain), state: z.string().regex(/^[a-f0-9]{64}$/),
    timestamp: z.coerce.number().int(),
  }).parse(Object.fromEntries(query));
  if (Math.abs(Date.now() / 1000 - timestamp) > 900) throw shopifyFail('Shopify authorization expired.', 409);
  const nonceScope = { stateHash: hash(state), domain: shop, expiresAt: active() };
  const merchantApps = shopifyMerchantAppsEnabled();
  const workspaceId = merchantApps ? (await ShopifyAuthorization.findOne(nonceScope).select('workspaceId').lean())?.workspaceId : undefined;
  if (merchantApps && !workspaceId) throw shopifyFail('Shopify authorization expired or has already been used.', 409);
  const app = await authorizationApp(shop, workspaceId ?? undefined);
  if (!verifyShopifyCallback(query, app.clientSecret)) throw shopifyFail('Shopify authorization could not be verified.', 403);
  const primaryApp = !merchantApps && app.clientId === process.env.SHOPIFY_CLIENT_ID?.trim();
  const nonce = await ShopifyAuthorization.findOneAndDelete({ ...nonceScope, workspaceId: workspaceId ?? null,
    clientId: primaryApp ? { $in: [app.clientId, null] } : app.clientId }).select('+bootstrapCredential').lean();
  if (!nonce) throw shopifyFail('Shopify authorization expired or has already been used.', 409);
  const { projectId, userId, requestId } = nonce;
  const project = await ProjectMetadata.findOne({ _id: projectId, status: { $ne: 'deleted' } });
  const access = await checkProjectAccess(project, userId);
  const current = await ProjectShopify.findOne({ projectId }).select('domain').lean();
  if (!project || workspaceId && workspaceId !== String(project.workspaceId) || !access.hasAccess || !(shopifyManager(access.role) || access.role === 'editor' && current?.domain === shop))
    throw shopifyFail('You do not have access to connect Shopify for this project.', 403);
  await requireAuthorizationPermission(String(project.workspaceId), userId);
  if (!await ConnectorLinkRequestModel.exists(pending(projectId, userId, requestId))) throw shopifyFail('This Shopify connection request has expired.', 409);
  const response = await fetch('https://' + shop + '/admin/oauth/access_token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: app.clientId, client_secret: app.clientSecret, code,
      ...(nonce.phase === 'bootstrap' ? { expiring: 1 } : {}) }),
  });
  const rawToken = response.ok ? await response.json() : {};
  if (nonce.phase === 'bootstrap') {
    const bootstrap = z.object({ access_token: z.string().min(1), expires_in: z.number().int().positive(), associated_user: z.never().optional() }).safeParse(rawToken);
    if (!bootstrap.success) throw shopifyFail('Shopify storefront authorization failed. Restart authorization.', 422);
    const state = randomBytes(32).toString('hex');
    const bootstrapCredential = await new EnvelopeEncryptionService().encrypt(bootstrap.data.access_token, aad(projectId, userId, shop));
    await ShopifyAuthorization.create({ stateHash: hash(state), projectId, userId, requestId, domain: shop, phase: 'user', clientId: app.clientId, workspaceId, bootstrapCredential,
      // This credential is used once during onboarding. Discard the refresh token:
      // background catalog actions must never inherit an owner's offline access.
      expiresAt: new Date(Date.now() + Math.min(15 * 60, bootstrap.data.expires_in) * 1000) });
    return { authorizeUrl: authorizationUrl(shop, state, 'user', app.clientId) };
  }
  const token = z.object({ access_token: z.string().min(1), expires_in: z.number().int().positive(), associated_user: z.object({ id: z.number() }) })
    .safeParse(rawToken);
  if (!token.success) throw shopifyFail('Shopify did not return a user-scoped access token. Restart authorization.', 422);
  const result = await shopifyAdmin<{ shop: { name: string; myshopifyDomain: string } }>(
    shop, token.data.access_token, 'query ShopIdentity { shop { name myshopifyDomain } }');
  if (result.shop.myshopifyDomain !== shop) throw shopifyFail('Shopify returned a different store domain.', 422);
  // Offline authorization is used only to prepare public Storefront access, never to perform collaborator catalog edits.
  let storefrontToken: string | undefined;
  if (nonce.bootstrapCredential) {
    const bootstrap = await new EnvelopeEncryptionService().decrypt(nonce.bootstrapCredential, aad(projectId, userId, shop));
    storefrontToken = await prepareShopifyStorefront(shop, bootstrap, projectId);
  }
  const credential = await new EnvelopeEncryptionService().encrypt(token.data.access_token, aad(projectId, userId, shop));
  const expiresAt = new Date(Date.now() + Math.min(token.data.expires_in, 86400) * 1000);
  await Promise.all([ProjectShopify.init(), ProjectShopifyGrant.init()]);
  await mongoose.connection.transaction(async session => {
    const prior = await ProjectShopify.findOne({ projectId }).session(session).lean();
    if (prior && prior.domain !== shop) throw shopifyFail('Disconnect the current store before changing stores.', 409);
    if (prior && prior.lifecycle !== 'preview' && (prior.clientId ?? process.env.SHOPIFY_CLIENT_ID?.trim()) !== app.clientId)
      throw shopifyFail('The Shopify app for this project changed. Start again.', 409);
    const claimed = await ConnectorLinkRequestModel.updateOne(pending(projectId, userId, requestId), { $set: { status: 'linked', shopifyDomain: shop } }, { session });
    if (!claimed.modifiedCount) throw shopifyFail('This Shopify connection request has expired.', 409);
    // A new connection identity invalidates approvals issued against the pre-claim session.
    if (prior?.lifecycle === 'preview') await ProjectShopify.deleteOne({ _id: prior._id }, { session });
    // Preserve the existing primary app representation and matching collaborator grants.
    const routedApp = primaryApp ? {} : { clientId: app.clientId };
    await ProjectShopify.updateOne({ projectId, domain: shop }, { $set: { name: result.shop.name.slice(0, 120), lifecycle: 'merchant', ...routedApp, ...(storefrontToken ? { storefrontToken } : {}) } }, { upsert: true, session });
    await ProjectShopifyGrant.updateOne({ projectId, userId, domain: shop }, { $set: { credential, expiresAt, ...routedApp } }, { upsert: true, session });
  });
  return { projectId };
}

export async function prepareShopifyStorefront(domain: string, token: string, projectId: string) {
  const title = 'Bump AI ' + projectId;
  const existing = await shopifyAdmin<{ shop: { storefrontAccessTokens: { nodes: { title: string; accessToken: string }[] } } }>(domain, token,
    'query PublicStorefrontTokens{shop{storefrontAccessTokens(first:100){nodes{title accessToken}}}}');
  const found = existing.shop.storefrontAccessTokens.nodes.find(row => row.title === title)?.accessToken;
  if (found) return found;
  const result = await shopifyAdmin<{ storefrontAccessTokenCreate: { storefrontAccessToken?: { accessToken: string }; userErrors: unknown[] } }>(domain, token,
    'mutation PublicStorefrontToken($input:StorefrontAccessTokenInput!){storefrontAccessTokenCreate(input:$input){storefrontAccessToken{accessToken} userErrors{field message}}}', { input: { title } });
  const created = result.storefrontAccessTokenCreate;
  if (created.userErrors.length || !created.storefrontAccessToken?.accessToken) throw shopifyFail('Shopify could not prepare public storefront access. Check the app’s Storefront permissions and reconnect.', 422);
  return created.storefrontAccessToken.accessToken;
}

export async function disconnectShopify(projectId: string) {
  const scope = { projectId, connector: 'shopify' as const, status: 'pending' as const };
  const [store, request] = await Promise.all([ProjectShopify.exists({ projectId }), ConnectorLinkRequestModel.exists(scope)]);
  if (!store && !request) return;
  await mongoose.connection.transaction(async session => {
    await ProjectShopify.deleteOne({ projectId }, { session });
    await ProjectShopifyGrant.deleteMany({ projectId }, { session });
    await ShopifyAuthorization.deleteMany({ projectId }, { session });
    await ShopifyStoreSelection.deleteMany({ projectId }, { session });
    await ConnectorLinkRequestModel.updateMany(scope, { $set: { status: 'skipped' } }, { session });
  });
}

export async function shopifyAdmin<T>(domain: string, token: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  if (!shopifyDomain.test(domain)) throw shopifyFail('The Shopify store domain is invalid.', 422);
  const response = await fetch('https://' + domain + '/admin/api/' + shopifyVersion + '/graphql.json', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }),
  });
  if (response.status === 401) throw shopifyFail('Your Shopify authorization has expired. Reconnect to continue.', 401);
  if (response.status === 403) throw shopifyFail('Your Shopify account or the app lacks permission for this action.', 403);
  if (!response.ok) throw shopifyFail('Shopify could not complete the request. Try again.', 502);
  const result = await response.json() as { data?: T; errors?: { extensions?: { code?: string } }[] };
  const codes = result.errors?.map(error => error.extensions?.code);
  if (codes?.includes('ACCESS_DENIED')) throw shopifyFail('Your Shopify account or the app lacks permission for this action.', 403);
  if (codes?.includes('THROTTLED')) throw shopifyFail('Shopify is rate limiting this store. Try again shortly.', 429);
  if (result.errors?.length || !result.data) throw shopifyFail('Shopify rejected the request.', 422);
  return result.data;
}

export async function shopifySession(projectId: string, userId: string) {
  const store = await ProjectShopify.findOne({ projectId }).select('+storefrontToken').lean();
  if (!store) return;
  if (store.lifecycle === 'preview') {
    const project = await ProjectMetadata.findById(projectId);
    const access = await checkProjectAccess(project, userId);
    if (!project || !access.hasAccess || !['owner', 'admin', 'editor'].includes(access.role ?? ''))
      throw shopifyFail('You do not have access to this Shopify preview store.', 403);
    await requireShopify(String(project.workspaceId));
    const { previewAdmin } = await import('./preview.js');
    return { store, admin: <T>(query: string, variables?: Record<string, unknown>) => previewAdmin<T>(projectId, store.domain, query, variables) };
  }
  const grant = await ProjectShopifyGrant.findOne({ projectId, userId, domain: store.domain, expiresAt: active(),
    ...shopifyGrantFilter(store.clientId) }).select('+credential').lean();
  if (!grant?.credential) return;
  const token = await new EnvelopeEncryptionService().decrypt(grant.credential, aad(projectId, userId, store.domain));
  return { store, admin: <T>(query: string, variables?: Record<string, unknown>) => shopifyAdmin<T>(store.domain, token, query, variables) };
}
