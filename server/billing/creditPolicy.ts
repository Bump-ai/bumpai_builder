import type { CreditSource } from '../models/CreditGrant.mongoose.js';

export const PURCHASED_CREDIT_ROLLOVER_MONTHS = 2;

export const ROLLOVER_CREDIT_SOURCES: readonly CreditSource[] = [
  'monthly',
  'upgrade_delta',
];

export function isRolloverCreditSource(source: CreditSource): boolean {
  return ROLLOVER_CREDIT_SOURCES.includes(source);
}

/**
 * Returns the same UTC time two calendar months later. Dates near month-end
 * are clamped to the final valid day (for example, December 31 -> February 28).
 */
export function purchasedCreditExpiresAt(purchasedAt: Date): Date {
  if (Number.isNaN(purchasedAt.getTime())) throw new Error('A valid purchase date is required.');

  const targetMonthIndex = purchasedAt.getUTCMonth() + PURCHASED_CREDIT_ROLLOVER_MONTHS;
  const targetYear = purchasedAt.getUTCFullYear() + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const finalDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const targetDay = Math.min(purchasedAt.getUTCDate(), finalDayOfTargetMonth);

  return new Date(Date.UTC(
    targetYear,
    targetMonth,
    targetDay,
    purchasedAt.getUTCHours(),
    purchasedAt.getUTCMinutes(),
    purchasedAt.getUTCSeconds(),
    purchasedAt.getUTCMilliseconds(),
  ));
}
