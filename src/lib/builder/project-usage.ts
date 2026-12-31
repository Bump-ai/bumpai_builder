export const usageRanges = [7, 30, 90] as const;
export type UsageRange = typeof usageRanges[number];

export const usageCategories = ["platform", "byok", "images"] as const;
export type UsageCategory = typeof usageCategories[number];
export const usageFunding = ["purchased", "free", "other", "unknown"] as const;
export type UsageFunding = typeof usageFunding[number];

export type UsageDay = {
  date: string;
  credits: Record<UsageCategory, Record<UsageFunding, number>>;
};

export type ProjectUsage = {
  days: UsageDay[];
  byok: { minutes: number; textTokens: number };
};

export function emptyUsageDay(date: string): UsageDay {
  const funding = () => ({ purchased: 0, free: 0, other: 0, unknown: 0 });
  return { date, credits: { platform: funding(), byok: funding(), images: funding() } };
}
