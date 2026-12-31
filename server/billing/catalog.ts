export type BillingPlanId = 'free' | 'solo' | 'team';

export const MONTHLY_PROMOTIONAL_CREDITS = 200;

export function monthlyPromotionGrantKey(workspaceId: string, paidAt: Date): string {
  return `monthly-promotion:${workspaceId}:${paidAt.toISOString().slice(0, 7)}`;
}

export interface BillingTier {
  planId: BillingPlanId;
  credits: number;
  monthlyPriceUsd: number;
  priceEnv?: string;
}

export function formatMonthlyPriceUsd(price: number): string {
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: Number.isInteger(price) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(price);
}

const paidPlans = ['solo', 'team'] as const;
export const FREE_WELCOME_CREDITS = 20;
export const FREE_DAILY_CREDITS = 7;
export const BLOCK_SIZE = 100;
const unitUsd = { solo: 5, team: 10 } as const;
export const BILLING_TIERS: BillingTier[] = [
  { planId: 'free', credits: FREE_DAILY_CREDITS, monthlyPriceUsd: 0 },
  ...paidPlans.flatMap(planId => Array.from({ length: 30 }, (_, i) => ({
    planId, credits: (i + 1) * BLOCK_SIZE, monthlyPriceUsd: (i + 1) * unitUsd[planId],
    priceEnv: 'STRIPE_PRICE_' + planId.toUpperCase() + '_BLOCK',
  }))),
];
export const STRIPE_UNIT_TIERS = BILLING_TIERS.filter(tier => tier.credits === BLOCK_SIZE);

export function findBillingTier(planId: BillingPlanId, credits: number): BillingTier | null {
  // Accept previous Free plan selections from clients with an older catalog.
  const allowance = planId === 'free' && (credits === 10 || credits === 20) ? FREE_DAILY_CREDITS : credits;
  return BILLING_TIERS.find(tier => tier.planId === planId && tier.credits === allowance) ?? null;
}

export function tierForBlockPrice(priceId: string | undefined, quantity: number,
  env: Record<string, string | undefined> = process.env): BillingTier | null {
  if (!priceId) return null;
  const unit = STRIPE_UNIT_TIERS.find(tier => env[tier.priceEnv!] === priceId);
  return unit ? findBillingTier(unit.planId, quantity * BLOCK_SIZE) : null;
}

// Old subscriptions used one Stripe price per allowance and a quantity of one.
const oldMonthlyPrices: Record<'solo' | 'team', Record<number, number>> = {
  solo: { 100: 5, 200: 10, 400: 15, 800: 20, 1200: 24, 2000: 28, 3000: 32 },
  team: { 100: 10, 200: 10, 300: 20, 400: 30, 800: 40, 1200: 49, 2000: 57, 3000: 65 },
};
export function legacyBillingTier(planId: BillingPlanId, credits: number): BillingTier | null {
  if (planId === 'free') return findBillingTier('free', credits);
  const price = oldMonthlyPrices[planId]?.[credits];
  return price === undefined ? null : { planId, credits, monthlyPriceUsd: price };
}

export function planRank(planId: BillingPlanId): number {
  return { free: 0, solo: 1, team: 2 }[planId];
}

export function isImmediateUpgrade(current: BillingTier, target: BillingTier): boolean {
  const noEntitlementDecreases = planRank(target.planId) >= planRank(current.planId)
    && target.monthlyPriceUsd >= current.monthlyPriceUsd
    && target.credits >= current.credits;
  const hasIncrease = planRank(target.planId) > planRank(current.planId)
    || target.monthlyPriceUsd > current.monthlyPriceUsd
    || target.credits > current.credits;
  return noEntitlementDecreases && hasIncrease;
}

export function upgradeCreditDelta(currentAllowance: number, targetAllowance: number): number {
  return Math.max(0, targetAllowance - currentAllowance);
}

export function invoiceCreditAmounts(
  planId: BillingPlanId,
  purchasedAllowance: number,
  previousAllowance: number,
  changeKind: string | undefined,
  billingReason: string | null | undefined,
  legacyPrice = false,
): { purchased: number; promotional: number } {
  const isUpgradeInvoice = changeKind === 'upgrade' && billingReason !== 'subscription_cycle';
  const isMonthlyInvoice = billingReason === 'subscription_create' || billingReason === 'subscription_cycle';
  return {
    purchased: isUpgradeInvoice ? upgradeCreditDelta(previousAllowance, purchasedAllowance) : purchasedAllowance,
    promotional: legacyPrice && planId !== 'free' && !(planId === 'team' && purchasedAllowance === 100)
      && isMonthlyInvoice && !isUpgradeInvoice ? MONTHLY_PROMOTIONAL_CREDITS : 0,
  };
}
