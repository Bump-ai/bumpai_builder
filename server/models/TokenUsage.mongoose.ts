import mongoose, { Schema, Document, Model } from 'mongoose';

export interface ITokenUsage extends Document {
  userId: string;
  projectId: mongoose.Types.ObjectId;
  sessionId: string;
  modelName: string;
  promptSnippet: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  thinkingTokens?: number;
  toolPromptTokens?: number;
  providerTotalTokens?: number;
  cachedTokens: number;
  over200kTokens: number;
  cacheReadOver200k: number;
  cost: number;
  billableModelCostUsd?: number;
  timestamp: Date;
  workspaceId?: mongoose.Types.ObjectId;
  memberId?: string;
  requestId?: string;
  providerMode: 'platform' | 'byok';
  platformCreditsUsed: number;
  builderRuntimeUsed: number;
}

type PricingRates = { input: number; output: number; cache: number; inputOver200k: number; outputOver200k: number; cacheOver200k: number };

const LEGACY_PRICING: Record<string, PricingRates> = {
  'gemini-3-flash-preview': {
    input: 0.50 / 1_000_000,
    output: 3.00 / 1_000_000,
    cache: 0.05 / 1_000_000,
    inputOver200k: 0.50 / 1_000_000,
    outputOver200k: 3.00 / 1_000_000,
    cacheOver200k: 0.05 / 1_000_000,
  },
};

const GEMINI_31_PRO_PREVIEW_PRICING: PricingRates = {
  input: 2.00 / 1_000_000,
  output: 12.00 / 1_000_000,
  cache: 0.20 / 1_000_000,
  inputOver200k: 4.00 / 1_000_000,
  outputOver200k: 18.00 / 1_000_000,
  cacheOver200k: 0.40 / 1_000_000,
};

// Gemini 3.7 and 3.8 Flash share standard token rates, without a long-context
// surcharge: https://ai.google.dev/gemini-api/docs/pricing#gemini-3.8-flash
const GEMINI_FLASH_PRICE_CHANGE = new Date('2027-01-01T00:00:00.000Z');
const GEMINI_CARBON_PRICE_CHANGE = new Date('2026-12-01T00:00:00.000Z');

function flatPricing(input: number, output: number, cache: number, multiplier: number): PricingRates {
  const rate = (usd: number) => usd * multiplier / 1_000_000;
  return {
    input: rate(input), output: rate(output), cache: rate(cache),
    inputOver200k: rate(input), outputOver200k: rate(output), cacheOver200k: rate(cache),
  };
}

function pricingFor(modelName: string, at: Date): PricingRates {
  if (modelName === 'gemini-3.1-pro-preview') return GEMINI_31_PRO_PREVIEW_PRICING;
  if (modelName === 'gemini-3.7-flash' || modelName === 'gemini-3.8-flash') {
    return flatPricing(0.75, 3.75, 0.075, at >= GEMINI_FLASH_PRICE_CHANGE ? 2 : 1);
  }
  if (modelName === 'gemini-4-neon') return flatPricing(3, 15, 0.15, 1);
  if (modelName === 'gemini-4-carbon') {
    return flatPricing(2, 10, 0.10, at >= GEMINI_CARBON_PRICE_CHANGE ? 2 : 1);
  }
  if (modelName === 'gpt-6.2-sol') return flatPricing(2, 10, 0.10, 1);
  if (modelName === 'gpt-6.1-terra') return flatPricing(1, 5, 0.05, 1);
  if (modelName === 'gpt-6-luna') return flatPricing(0.10, 0.50, 0.01, 1);
  // Keep the historical rates and fallback for existing usage records.
  return LEGACY_PRICING[modelName] || GEMINI_31_PRO_PREVIEW_PRICING;
}

export const calculateCost = (
  modelName: string,
  inputTokens: number,
  outputTokens: number,
  cachedTokens: number,
  over200k?: number,
  cacheReadOver200k?: number,
  at: Date = new Date(),
) => {
  const rates = pricingFor(modelName, at);
  const safeCachedTokens = Math.min(Math.max(0, cachedTokens), Math.max(0, inputTokens));
  if (['gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'].includes(modelName) && inputTokens > 272_000) {
    return 2 * ((inputTokens - safeCachedTokens) * rates.input + safeCachedTokens * rates.cache) + 1.5 * outputTokens * rates.output;
  }
  const safeCacheOver200k = Math.min(Math.max(0, cacheReadOver200k || 0), safeCachedTokens);
  const nonCachedInput = Math.max(0, inputTokens - safeCachedTokens);
  const nonCachedOver200k = Math.min(
    nonCachedInput,
    Math.max(0, (over200k || 0) - safeCacheOver200k),
  );

  const inputCost = (nonCachedInput - nonCachedOver200k) * rates.input + nonCachedOver200k * rates.inputOver200k;
  const usesOver200kTier = Math.max(0, over200k || 0) > 0 || safeCacheOver200k > 0;
  const outputCost = outputTokens * (usesOver200kTier ? rates.outputOver200k : rates.output);
  const cacheCost = (safeCachedTokens - safeCacheOver200k) * rates.cache + safeCacheOver200k * rates.cacheOver200k;

  return inputCost + outputCost + cacheCost;
};

const TokenUsageSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'ProjectMetadata', required: true },
    sessionId: { type: String, required: true },
    modelName: { type: String, required: true },
    promptSnippet: { type: String },
    inputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    totalTokens: { type: Number, default: 0 },
    thinkingTokens: Number,
    toolPromptTokens: Number,
    providerTotalTokens: Number,
    cachedTokens: { type: Number, default: 0 },
    over200kTokens: { type: Number, default: 0 },
    cacheReadOver200k: { type: Number, default: 0 },
    cost: { type: Number, default: 0 },
    billableModelCostUsd: Number,
    timestamp: { type: Date, default: Date.now },
    workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', index: true },
    memberId: { type: String, index: true },
    requestId: { type: String, index: true },
    providerMode: { type: String, enum: ['platform', 'byok'], default: 'platform', index: true },
    platformCreditsUsed: { type: Number, default: 0 },
    builderRuntimeUsed: { type: Number, default: 0 },
  }
);

// Legacy artifact recovery groups historical actors within one project.
TokenUsageSchema.index({ projectId: 1, userId: 1 });
TokenUsageSchema.index({ timestamp: 1 });

// ✅ FIXED: Use async function instead of 'next' callback
TokenUsageSchema.pre('save', async function() {
  if (this.isModified('inputTokens') || this.isModified('outputTokens') || this.isModified('cachedTokens')) {
    const input = this.inputTokens || 0;
    const output = this.outputTokens || 0;
    const cached = this.cachedTokens || 0;
    const over200k = this.over200kTokens || 0;
    const cacheOver200k = this.cacheReadOver200k || 0;

    this.totalTokens = input + output;
    this.cost = this.providerMode === 'byok' ? 0 :
      calculateCost(this.modelName, input, output, cached, over200k, cacheOver200k, this.timestamp);
    if (this.providerMode === 'platform' && ['gemini-4-carbon', 'gemini-4-neon', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'].includes(this.modelName)) {
      // Keep the provider estimate separate from the Flash rate used for customer credits.
      this.billableModelCostUsd = calculateCost('gemini-3.8-flash', input, output, cached, over200k, cacheOver200k, this.timestamp);
    }
  }
});

export const TokenUsage: Model<ITokenUsage> =
  mongoose.models.TokenUsage || mongoose.model<ITokenUsage>('TokenUsage', TokenUsageSchema);
