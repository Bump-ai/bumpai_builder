import { creditsForBuildCost } from './buildPricing.js';

export function imageCreditsForProviderCost(usd: number, revenueUsdPerCredit?: number): number {
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  return creditsForBuildCost(usd, revenueUsdPerCredit);
}

// Standard Gemini 3.1 Flash-Lite Image, 1K output.
export function imageProviderUsage(usage: {
  promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number;
  candidatesTokensDetails?: { modality?: string; tokenCount?: number }[]; totalTokenCount?: number;
} | undefined, imageReturned: boolean) {
  const input = usage?.promptTokenCount;
  const output = usage?.candidatesTokenCount;
  const imageDetails = usage?.candidatesTokensDetails?.filter(detail =>
    detail.modality === 'IMAGE' && detail.tokenCount != null);
  const imageTokens = imageDetails?.length
    ? imageDetails.reduce((sum, detail) => sum + detail.tokenCount!, 0)
    : imageReturned ? 1120 : 0;
  const thinkingTokens = usage?.thoughtsTokenCount ?? 0;
  const textTokens = Math.max(0, (output ?? 0) - imageTokens);
  const estimatedUsd = ((input ?? 0) * 0.25 + imageTokens * 30 + (textTokens + thinkingTokens) * 1.5) / 1e6;
  return {
    at: new Date(), imageReturned, inputTokens: input, outputTokens: output == null ? undefined : output + thinkingTokens,
    imageTokens, textTokens, thinkingTokens, providerTotalTokens: usage?.totalTokenCount, estimatedUsd,
    estimatedOutput: !imageDetails?.length || input == null || output == null,
  };
}
