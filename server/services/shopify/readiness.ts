import type { ShopifyReadiness } from '../../../src/lib/builder/shopify.js';
import type { shopifySession } from './connection.js';
import { checkShopifyOnlineStoreLock } from './storefront.js';

type Admin = NonNullable<Awaited<ReturnType<typeof shopifySession>>>['admin'];

// These fields describe Shopify setup, not payment-provider activation or a completed order.
export async function readShopifyReadiness(admin: Admin, store: { domain: string; storefrontToken?: string | null; lifecycle?: string }): Promise<ShopifyReadiness> {
  // A CLI preview grant cannot create a Storefront token. A plan recommendation cannot repair that grant.
  // Do not query merchant billing or infer an ownership claim from a stale preview credential.
  if (store.lifecycle === 'preview') return {
    connectionMode: 'preview', plan: 'Not checked', setupRequired: true, developmentStore: true,
    planNeedsAttention: false, onlineStoreLocked: null, checkoutVerified: false, checkedAt: new Date().toISOString(),
    message: 'This Shopify preview connection does not provide Bump storefront or cart access.',
    guidance: 'You can build the catalog before claim and open Shopify’s own preview from Manage Shopify store. Claim the store if needed, then connect your Shopify account to Bump. If Shopify rejects the app installation, Bump support must check the app’s distribution and permissions. A paid plan does not grant app installation permission. Checkout still needs a separate test after connection.',
  };
  const { shop } = await admin<{ shop: { setupRequired: boolean; plan: { publicDisplayName: string; partnerDevelopment: boolean } } }>(
    'query StoreReadiness{shop{setupRequired plan{publicDisplayName partnerDevelopment}}}');
  const plan = shop.plan.publicDisplayName;
  const planName = plan.trim().toLowerCase();
  const planNeedsAttention = ['trial', 'inactive', 'paused'].includes(planName);
  const trial = planName === 'trial' && !shop.plan.partnerDevelopment;
  const onlineStoreLocked = await checkShopifyOnlineStoreLock(store.domain, store.storefrontToken);
  let message = shop.setupRequired ? 'Shopify reports outstanding store setup steps.'
    : 'Shopify reports no outstanding setup steps. Checkout still needs verification.';
  if (trial) message = 'Choose a paid plan in Shopify Admin under Settings → Plan to unlock selling.';
  else if (planNeedsAttention) message = 'Review your Shopify plan before accepting orders.';
  if (onlineStoreLocked) message = 'Shopify reports that the Online Store channel is locked. ' +
    (trial ? message : 'Check your Online Store channel and plan in Shopify Admin.');
  return {
    connectionMode: 'merchant',
    plan, setupRequired: shop.setupRequired, developmentStore: shop.plan.partnerDevelopment,
    planNeedsAttention, onlineStoreLocked, checkoutVerified: false, checkedAt: new Date().toISOString(),
    message,
    guidance: 'In Shopify Admin, review your plan, activate a payment provider, check shipping and markets, and complete a test order. A connected store or Ready to sell badge does not prove checkout works. Keep storefront password protection in mind when testing. Do not change billing automatically.',
  };
}
