import { createHash, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import Project from '../../models/ProjectMetadata.mongoose.js';
import Member from '../../models/WorkspaceMember.mongoose.js';
import { ConnectorLinkRequestModel } from '../../models/ConnectorLinkRequest.mongoose.js';
import { ProjectShopify, ProjectShopifyGrant, ProjectShopifyPreview, ShopifyStoreSelection } from '../../models/ProjectShopify.mongoose.js';
import { ShopifyInstallation, ShopifyPublicHandoff } from '../../models/ShopifyPublic.mongoose.js';
import { checkProjectAccess } from '../../utils/workspaceUtils.js';
import { platformOrigin } from '../app-auth/policy.js';
import { credentialAad, EnvelopeEncryptionService } from '../credentials/EnvelopeEncryptionService.js';
import { isLocalMode } from '../../local/config.js';
import { shopifyDomain } from '../../../src/lib/builder/shopify.js';
import { shopifyScopes, shopifyPublicCallbackPath } from './app-config.js';
import { prepareShopifyStorefront, requireAuthorizationPermission, shopifyAdmin, shopifyConfigured, shopifyFail, shopifyManager, verifyShopifyCallback } from './connection.js';

export const publicCallbackPath = shopifyPublicCallbackPath;
export const publicConnectionPath = '/integrations/shopify/connection';
export const publicCookie = 'bump_shopify_public';
export const publicMode = () => process.env.SHOPIFY_PUBLIC_APP === 'true';
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const opaque = () => randomBytes(32).toString('hex');
const active = () => ({ $gt: new Date() });
export function shopifyPublicAad(id: string, provider = 'shopify-install') {
  return credentialAad({ environment: process.env.BUMPAI_ENVIRONMENT || (isLocalMode() ? 'local' : 'default'),
    userId: 'system', credentialId: id, provider });
}
function requirePublic() {
  if (!publicMode() || !shopifyConfigured()) throw shopifyFail('Shopify public installation is not configured.', 503);
}
function signed(query: URLSearchParams) {
  requirePublic();
  const domain = query.get('shop') || '', time = Number(query.get('timestamp'));
  if (!shopifyDomain.test(domain) || !Number.isInteger(time) || Math.abs(Date.now() / 1000 - time) > 900
    || !verifyShopifyCallback(query, process.env.SHOPIFY_CLIENT_SECRET!)) throw shopifyFail('Shopify installation could not be verified. Start again from Shopify.', 403);
  return domain;
}
function url(domain: string, state: string, phase: string) {
  const result = new URL(`https://${domain}/admin/oauth/authorize`);
  result.search = new URLSearchParams({ client_id: process.env.SHOPIFY_CLIENT_ID!, scope: shopifyScopes.join(','),
    redirect_uri: platformOrigin() + publicCallbackPath, state, ...(phase === 'user' ? { 'grant_options[]': 'per-user' } : {}) }).toString();
  return result.href;
}
export async function beginPublicInstall(query: URLSearchParams, selectionCookie?: string) {
  const domain = signed(query), state = opaque(), browser = opaque();
  // A pending project is only a suggestion until the signed-in Bump user confirms it.
  const selection = selectionCookie && /^[a-f0-9]{64}$/.test(selectionCookie)
    ? await ShopifyStoreSelection.findOneAndDelete({ stateHash: digest(selectionCookie), expiresAt: active() }).lean() : null;
  await ShopifyPublicHandoff.create({ clientId: process.env.SHOPIFY_CLIENT_ID, domain, stateHash: digest(state),
    browserHash: digest(browser), phase: 'bootstrap', expiresAt: new Date(Date.now() + 900_000),
    ...(selection ? { userId: selection.userId, projectId: selection.projectId, requestId: selection.requestId } : {}) });
  return { url: url(domain, state, 'bootstrap'), browser };
}
export async function finishPublicInstall(query: URLSearchParams, browser?: string) {
  const domain = signed(query), state = query.get('state') || '', code = query.get('code') || '';
  if (!browser || !/^[a-f0-9]{64}$/.test(browser) || !/^[a-f0-9]{64}$/.test(state) || !code || code.length > 256) throw shopifyFail('Shopify browser authorization expired. Start again.', 403);
  const next = opaque();
  // Rotate state before exchange, so callback replay never exchanges the same code twice.
  const row = await ShopifyPublicHandoff.findOneAndUpdate({ stateHash: digest(state), browserHash: digest(browser),
    clientId: process.env.SHOPIFY_CLIENT_ID, domain, phase: { $in: ['bootstrap', 'user'] }, expiresAt: active() },
  { $set: { stateHash: digest(next), phase: 'connecting' } }).lean();
  if (!row) throw shopifyFail('Shopify authorization expired or was already used.', 409);
  const response = await fetch(`https://${domain}/admin/oauth/access_token`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: process.env.SHOPIFY_CLIENT_ID,
      client_secret: process.env.SHOPIFY_CLIENT_SECRET, code, ...(row.phase === 'bootstrap' ? { expiring: 1 } : {}) }) });
  const raw = response.ok ? await response.json() : {};
  const encryption = new EnvelopeEncryptionService(), aad = shopifyPublicAad(String(row._id));
  if (row.phase === 'bootstrap') {
    const token = z.object({ access_token: z.string().min(1), expires_in: z.number().positive(), associated_user: z.never().optional() }).safeParse(raw);
    if (!token.success) throw shopifyFail('Shopify did not return expiring storefront authorization. Start again.', 422);
    await ShopifyPublicHandoff.updateOne({ _id: row._id }, { $set: { phase: 'user', offline: await encryption.encrypt(token.data.access_token, aad),
      expiresAt: new Date(Math.min(row.expiresAt.getTime(), Date.now() + token.data.expires_in * 1000)) } });
    return { url: url(domain, next, 'user') };
  }
  const token = z.object({ access_token: z.string().min(1), expires_in: z.number().positive(), associated_user: z.object({ id: z.number() }) }).safeParse(raw);
  if (!token.success) throw shopifyFail('Shopify user authorization failed. Start again.', 422);
  const identity = await shopifyAdmin<{ shop: { name: string; myshopifyDomain: string } }>(domain, token.data.access_token, 'query ShopIdentity { shop { name myshopifyDomain } }');
  if (identity.shop.myshopifyDomain !== domain) throw shopifyFail('Shopify returned a different store.', 422);
  await ShopifyPublicHandoff.updateOne({ _id: row._id }, { $set: { phase: 'ready', name: identity.shop.name.slice(0, 120),
    online: await encryption.encrypt(token.data.access_token, aad), authorizedAt: new Date(),
    onlineExpiresAt: new Date(Date.now() + Math.min(token.data.expires_in, 86400) * 1000) } });
  return { url: platformOrigin() + '/connect/shopify' };
}
async function ready(browser?: string) {
  requirePublic();
  if (!browser || !/^[a-f0-9]{64}$/.test(browser)) throw shopifyFail('Start Shopify connection again to continue.', 409);
  const row = await ShopifyPublicHandoff.findOne({ clientId: process.env.SHOPIFY_CLIENT_ID, browserHash: digest(browser), phase: 'ready',
    expiresAt: active(), onlineExpiresAt: active() }).select('+offline +online').lean();
  if (!row) throw shopifyFail('Shopify connection expired or was already completed. Start again.', 409);
  return row;
}
export async function publicInstallStatus(browser: string | undefined, userId: string) {
  const row = await ready(browser);
  if (row.userId && row.userId !== userId) throw shopifyFail('Sign into the Bump account that started this connection.', 403);
  const memberships = await Member.find({ userId, role: { $in: ['owner', 'admin'] } }).select('workspaceId').lean();
  const candidates = await Project.find({ status: { $ne: 'deleted' }, $or: [{ userId }, { workspaceId: { $in: memberships.map(item => item.workspaceId) } }] }).sort({ updatedAt: -1 }).limit(200);
  const projects: { id: string; name: string }[] = [];
  for (const project of candidates) {
    if (!shopifyManager((await checkProjectAccess(project, userId)).role)) continue;
    const linked = await ProjectShopify.findOne({ projectId: String(project._id) }).select('domain').lean();
    if (linked && linked.domain !== row.domain) continue;
    projects.push({ id: String(project._id), name: project.name });
  }
  // Same-origin readable nonce is a CSRF proof, not an Admin credential.
  return { domain: row.domain, name: row.name, projects, suggestedProjectId: row.projectId, csrf: row.stateHash };
}
export async function connectPublicInstall(browser: string | undefined, userId: string, input: unknown) {
  const { projectId, csrf } = z.strictObject({ projectId: z.string().regex(/^[a-f0-9]{24}$/), csrf: z.string().regex(/^[a-f0-9]{64}$/) }).parse(input);
  const row = await ready(browser);
  if (row.stateHash !== csrf || row.userId && row.userId !== userId) throw shopifyFail('This Shopify connection belongs to another session.', 403);
  const project = await Project.findOne({ _id: projectId, status: { $ne: 'deleted' } });
  if (!project || !shopifyManager((await checkProjectAccess(project, userId)).role)) throw shopifyFail('Only a project owner or admin can connect this store.', 403);
  await requireAuthorizationPermission(String(project.workspaceId), userId);
  const current = await ProjectShopify.findOne({ projectId }).lean();
  if (current && current.domain !== row.domain) throw shopifyFail('Disconnect the other Shopify store first.', 409);
  if (row.projectId && row.projectId !== projectId) throw shopifyFail('Use the project that started this connection.', 409);
  if (row.requestId) {
    const request = await ConnectorLinkRequestModel.findOne({ _id: row.requestId, projectId, userId, connector: 'shopify', status: 'pending', expiresAt: active() }).lean();
    if (!request) throw shopifyFail('The project connection request was skipped or expired.', 409);
    const preview = request.setup === 'new' ? await ProjectShopifyPreview.findOne({ projectId, status: 'ready' }).lean() : null;
    if (preview?.domain && preview.domain !== row.domain) throw shopifyFail('Choose the Shopify store created for this project.', 409);
  }
  if (!row.offline || !row.online || !row.authorizedAt) throw shopifyFail('Shopify authorization is incomplete. Start again.', 409);
  if (!(await ShopifyPublicHandoff.updateOne({ _id: row._id, phase: 'ready' }, { $set: { phase: 'connecting' } })).modifiedCount) throw shopifyFail('This connection is already being completed.', 409);
  try {
    const encryption = new EnvelopeEncryptionService(), aad = shopifyPublicAad(String(row._id));
    const storefrontToken = await prepareShopifyStorefront(row.domain, await encryption.decrypt(row.offline, aad), projectId);
    const credential = await encryption.encrypt(await encryption.decrypt(row.online, aad), credentialAad({
      environment: process.env.BUMPAI_ENVIRONMENT || (isLocalMode() ? 'local' : 'default'), provider: 'shopify', userId, credentialId: projectId + ':' + row.domain }));
    await Promise.all([ShopifyInstallation.init(), ProjectShopify.init(), ProjectShopifyGrant.init()]);
    await mongoose.connection.transaction(async session => {
      const lifecycle = await ShopifyInstallation.findOneAndUpdate({ clientId: row.clientId, domain: row.domain }, { $set: { updatedAt: new Date() } }, { upsert: true, returnDocument: 'after', session });
      if (lifecycle.revokedAt && lifecycle.revokedAt >= row.authorizedAt!) throw shopifyFail('Shopify was uninstalled during connection. Install it again.', 409);
      const prior = await ProjectShopify.findOne({ projectId }).session(session).lean();
      if (prior && prior.domain !== row.domain) throw shopifyFail('The project store changed. Refresh and try again.', 409);
      if (row.requestId) {
        const changed = await ConnectorLinkRequestModel.updateOne({ _id: row.requestId, projectId, userId, connector: 'shopify', status: 'pending', expiresAt: active() },
          { $set: { status: 'linked', shopifyDomain: row.domain } }, { session });
        if (!changed.modifiedCount) throw shopifyFail('The project connection request was skipped or expired.', 409);
      }
      if (prior?.lifecycle === 'preview' || prior?.clientId && prior.clientId !== row.clientId) await ProjectShopify.deleteOne({ _id: prior._id }, { session });
      await ProjectShopify.updateOne({ projectId, domain: row.domain }, { $set: { name: row.name, lifecycle: 'merchant', storefrontToken, clientId: row.clientId, authorizedAt: row.authorizedAt } }, { upsert: true, session });
      await ProjectShopifyGrant.updateOne({ projectId, userId, domain: row.domain }, { $set: { credential, expiresAt: row.onlineExpiresAt, clientId: row.clientId, authorizedAt: row.authorizedAt } }, { upsert: true, session });
      const consumed = await ShopifyPublicHandoff.updateOne({ _id: row._id, phase: 'connecting', expiresAt: active() },
        { $set: { phase: 'consumed' }, $unset: { offline: '', online: '' } }, { session });
      if (!consumed.modifiedCount) throw shopifyFail('Shopify connection expired. Start again.', 409);
    });
    return { projectId };
  } catch (error) {
    await ShopifyPublicHandoff.updateOne({ _id: row._id, phase: 'connecting' }, { $set: { phase: 'ready' } });
    throw error;
  }
}
