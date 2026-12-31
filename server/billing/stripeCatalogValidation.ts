import type Stripe from 'stripe';
import type { BillingTier } from './catalog.js';
import { assertStripeObjectMode } from './stripeEnvironment.js';

export function assertStripePrice(
  tier: BillingTier,
  price: Stripe.Price,
  env: Record<string, string | undefined>,
): void {
  assertStripeObjectMode(price, env);
  if (!price.active || price.currency !== 'usd' || price.unit_amount !== Math.round(tier.monthlyPriceUsd * 100)
    || price.billing_scheme !== 'per_unit' || price.recurring?.interval !== 'month'
    || price.recurring.interval_count !== 1 || price.recurring.usage_type !== 'licensed') {
    throw new Error(`Stripe recurring price does not match ${tier.planId} ${tier.credits}.`);
  }
  if (typeof price.product !== 'string' && ('deleted' in price.product || !price.product.active)) {
    throw new Error(`Stripe product is inactive for ${tier.planId} ${tier.credits}.`);
  }
}

export function assertStripeTier(
  tier: BillingTier,
  price: Stripe.Price,
  env: Record<string, string | undefined>,
): void {
  assertStripePrice(tier, price, env);
}
