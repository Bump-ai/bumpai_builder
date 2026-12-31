import { TokenUsage } from '../models/TokenUsage.mongoose.js';
import { creditsForBuildCost, estimatedBuildComputeUsd } from './buildPricing.js';
import { extendBuildReservation } from './creditService.js';

export interface CallUsage {
  input_tokens: number;
  output_tokens: number;
  input_token_details?: { cache_read?: number };
  thinkingTokens?: number;
  toolPromptTokens?: number;
  providerTotalTokens?: number;
}

export interface ModelUsageMeter {
  beforeCall(): Promise<void>;
  record(usage: CallUsage): Promise<void>;
}

export function createBuildUsageMeter(build: {
  requestId: string; workspaceId: string; memberId: string; aiProjectId: string;
  sessionId: string; modelName: string; userPrompt: string; startedAt: Date; revenueUsdPerCredit?: number;
}): ModelUsageMeter {
  let reserved = 0;
  let billableCost = 0;
  let previousCallCost = 0;
  return {
    async beforeCall() {
      const compute = estimatedBuildComputeUsd(Date.now() - build.startedAt.getTime());
      const target = Math.max(5, creditsForBuildCost(billableCost + previousCallCost + compute, build.revenueUsdPerCredit));
      if (target > reserved) reserved = await extendBuildReservation(build.requestId, target);
    },
    async record(usage) {
      const input = usage.input_tokens;
      const output = usage.output_tokens;
      const cached = usage.input_token_details?.cache_read ?? 0;
      if (![input, output, cached].every(n => Number.isSafeInteger(n) && n >= 0) || cached > input) {
        throw new Error('The provider returned invalid token usage for this build.');
      }
      const receipt = await TokenUsage.create({
        userId: build.memberId, memberId: build.memberId, projectId: build.aiProjectId,
        workspaceId: build.workspaceId, sessionId: build.sessionId, requestId: build.requestId,
        promptSnippet: build.userPrompt.slice(0, 100), modelName: build.modelName,
        inputTokens: input, outputTokens: output, cachedTokens: cached,
        over200kTokens: input > 200000 ? input : 0, cacheReadOver200k: input > 200000 ? cached : 0,
        thinkingTokens: usage.thinkingTokens, toolPromptTokens: usage.toolPromptTokens,
        providerTotalTokens: usage.providerTotalTokens, providerMode: 'platform', platformCreditsUsed: 0,
      });
      previousCallCost = receipt.billableModelCostUsd ?? receipt.cost;
      billableCost += previousCallCost;
    },
  };
}
