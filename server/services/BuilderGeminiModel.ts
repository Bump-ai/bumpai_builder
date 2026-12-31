import { AsyncLocalStorage } from 'node:async_hooks';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import type { CallUsage, ModelUsageMeter } from '../billing/buildUsageMeter.js';
import { findModelConfig } from '../config/llm_models.js';

interface GoogleUsage {
  promptTokenCount?: number;
  cachedContentTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  toolUsePromptTokenCount?: number;
  totalTokenCount?: number;
}

export function geminiCallUsage(raw: GoogleUsage): CallUsage {
  const thinkingTokens = raw.thoughtsTokenCount ?? 0;
  const toolPromptTokens = raw.toolUsePromptTokenCount ?? 0;
  return {
    input_tokens: (raw.promptTokenCount ?? 0) + toolPromptTokens,
    output_tokens: (raw.candidatesTokenCount ?? 0) + thinkingTokens,
    input_token_details: { cache_read: raw.cachedContentTokenCount ?? 0 },
    thinkingTokens, toolPromptTokens, providerTotalTokens: raw.totalTokenCount,
  };
}

// Builder streams graph steps. One complete Gemini response per model step gives
// us the provider receipt before LangChain drops the thinking and tool-use fields.
export class BuilderGeminiModel extends ChatGoogleGenerativeAI {
  private readonly callOptions = new AsyncLocalStorage<this['ParsedCallOptions']>();
  constructor(options: ConstructorParameters<typeof ChatGoogleGenerativeAI>[0],
    private readonly meter?: ModelUsageMeter) {
    super({ ...options, streaming: false, disableStreaming: true });
  }

  override get _isMultimodalModel(): boolean {
    // The SDK's name heuristic misses new generations and the rolling aliases.
    return findModelConfig(`gemini:${this.model}`)?.supportsImageInput ?? super._isMultimodalModel;
  }

  override _generate(...args: Parameters<ChatGoogleGenerativeAI['_generate']>) {
    return this.callOptions.run(args[1], () => super._generate(...args));
  }

  override async completionWithRetry(...args: Parameters<ChatGoogleGenerativeAI['completionWithRetry']>) {
    const result = await super.completionWithRetry(args[0], args[1] ?? this.callOptions.getStore());
    const raw = result.response.usageMetadata;
    if (!raw) {
      if (this.meter) throw new Error('Gemini returned no usage receipt for this build.');
      return result;
    }
    const usage = geminiCallUsage(raw);
    await this.meter?.record(usage);
    result.response.usageMetadata = {
      ...raw, promptTokenCount: usage.input_tokens, candidatesTokenCount: usage.output_tokens,
    };
    return result;
  }
}
