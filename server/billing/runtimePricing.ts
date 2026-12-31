export const BYOK_REFERENCE_CREDITS = 100;
export const BYOK_REFERENCE_HOURS = 10;
export const BYOK_CREDITS_PER_HOUR = BYOK_REFERENCE_CREDITS / BYOK_REFERENCE_HOURS;
export const BYOK_CREDITS_PER_MINUTE = BYOK_CREDITS_PER_HOUR / 60;
export const BYOK_CREDITS_PER_MILLISECOND = BYOK_CREDITS_PER_MINUTE / 60_000;

const CREDIT_PRECISION = 5;

export function roundCredits(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Number(value.toFixed(CREDIT_PRECISION));
}

export function calculateByokRuntimeCredits(runtimeMs: number): number {
  if (!Number.isFinite(runtimeMs) || runtimeMs <= 0) return 0;
  return roundCredits(runtimeMs * BYOK_CREDITS_PER_MILLISECOND);
}

export function calculateByokMaxRuntimeMs(availableCredits: number): number {
  if (!Number.isFinite(availableCredits) || availableCredits <= 0) return 0;
  return Math.floor(availableCredits * 3_600_000 / BYOK_CREDITS_PER_HOUR);
}
