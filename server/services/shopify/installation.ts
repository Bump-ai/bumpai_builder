import { createHash, randomBytes } from 'node:crypto';
import { ConnectorLinkRequestModel } from '../../models/ConnectorLinkRequest.mongoose.js';
import ProjectMetadata, { type IProjectMetadata } from '../../models/ProjectMetadata.mongoose.js';
import { ShopifyStoreSelection } from '../../models/ProjectShopify.mongoose.js';
import { checkProjectAccess } from '../../utils/workspaceUtils.js';
import { shopifyDomain } from '../../../src/lib/builder/shopify.js';
import { beginShopifyAuthorization, requireAuthorizationPermission, shopifyFail, shopifyManager, verifyShopifyCallback } from './connection.js';
import { shopifyInstallPath } from './app-config.js';
import { shopifyMerchantAppsEnabled } from './merchant-apps.js';

export { shopifyInstallPath };
export const shopifySelectionCookie = 'bump_shopify_selection';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

/** Use the installation URL issued for this app, never invent a Shopify account-list API. */
export function shopifyInstallUrl(): string | undefined {
  if (shopifyMerchantAppsEnabled()) return;
  try {
    const url = new URL(process.env.SHOPIFY_INSTALL_URL ?? '');
    if (url.protocol !== 'https:' || !['admin.shopify.com', 'apps.shopify.com'].includes(url.hostname)
      || url.port || url.username || url.password || url.hash || url.searchParams.get('no_redirect') === 'true') return;
    return url.href;
  } catch { return; }
}

export async function beginShopifyStoreSelection(project: IProjectMetadata, userId: string, requestId: string) {
  await requireAuthorizationPermission(String(project.workspaceId), userId);
  const url = shopifyInstallUrl();
  if (!url) throw shopifyFail('Shopify store selection is unavailable. Enter your store address instead.', 503);
  if (!/^[a-f0-9]{24}$/.test(requestId) || !await ConnectorLinkRequestModel.exists({
    _id: requestId, projectId: String(project._id), userId, connector: 'shopify', status: 'pending', expiresAt: { $gt: new Date() },
  })) throw shopifyFail('This Shopify connection request has expired.', 409);
  const state = randomBytes(32).toString('hex');
  await ShopifyStoreSelection.create({ stateHash: digest(state), projectId: String(project._id), userId, requestId, expiresAt: new Date(Date.now() + 15 * 60_000) });
  return { url, state };
}

export async function finishShopifyStoreSelection(query: URLSearchParams, state?: string) {
  const shop = query.get('shop') ?? '', timestamp = Number(query.get('timestamp'));
  if (!process.env.SHOPIFY_CLIENT_SECRET || !verifyShopifyCallback(query, process.env.SHOPIFY_CLIENT_SECRET)
    || !shopifyDomain.test(shop) || !Number.isInteger(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 900
    || !state || !/^[a-f0-9]{64}$/.test(state)) throw shopifyFail('Store selection could not be verified. Return to Bump and choose your store again.', 403);
  const handoff = await ShopifyStoreSelection.findOneAndDelete({ stateHash: digest(state), expiresAt: { $gt: new Date() } }).lean();
  if (!handoff) throw shopifyFail('Store selection expired or was already used. Return to Bump and try again.', 409);
  const project = await ProjectMetadata.findOne({ _id: handoff.projectId, status: { $ne: 'deleted' } });
  const access = await checkProjectAccess(project, handoff.userId);
  if (!project || !access.hasAccess || !shopifyManager(access.role)) throw shopifyFail('You no longer have access to connect this store.', 403);
  // Existing-store, provisioned-store, workspace and pending-request checks run again here.
  return beginShopifyAuthorization(project, handoff.userId, { shop, requestId: handoff.requestId });
}
