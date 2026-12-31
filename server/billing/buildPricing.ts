// Estimated production node and boot-disk cost per active build hour.
// The 102-build production benchmark measured $1.1032 over 11.691 build-hours.
export const BUILD_COMPUTE_USD_PER_HOUR = 0.095;
export const BUILD_GROSS_MARGIN = 0.10;
// Solo sets the shared burn rate for the new linear catalog.
export const BUILD_REVENUE_USD_PER_CREDIT = 0.05;
// A grandfathered $32 bundle could fund 3,200 credits including its bonus.
export const LEGACY_REVENUE_USD_PER_CREDIT = 0.01;

export function estimatedBuildComputeUsd(runtimeMs: number): number {
  if (!Number.isFinite(runtimeMs) || runtimeMs < 0) throw new Error('Invalid build duration');
  return runtimeMs / 3_600_000 * BUILD_COMPUTE_USD_PER_HOUR;
}

/** Round up once per charge to the nearest hundredth of a credit. */
export function creditsForBuildCost(costUsd: number, revenueUsdPerCredit = BUILD_REVENUE_USD_PER_CREDIT): number {
  if (!Number.isFinite(costUsd) || costUsd < 0) throw new Error('Invalid build cost');
  if (revenueUsdPerCredit !== BUILD_REVENUE_USD_PER_CREDIT && revenueUsdPerCredit !== LEGACY_REVENUE_USD_PER_CREDIT) {
    throw new Error('Unknown build pricing rate');
  }
  const hundredths = costUsd * 100 / (revenueUsdPerCredit * (1 - BUILD_GROSS_MARGIN));
  // Remove floating-point noise at a whole-hundredth boundary.
  return Math.ceil(hundredths - Number.EPSILON * hundredths) / 100;
}
