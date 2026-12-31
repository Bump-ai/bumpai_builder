import { ChatOpenAI } from '@langchain/openai';
import type { ModelConfig } from '../config/llm_models.js';
import { normalizeReasoningEffort, reasoningControlForModel, reasoningEffortForModel } from '../../src/lib/builder/reasoning-effort.js';

export function openCodeChatReasoning(modelId: string, effort: unknown) {
  if (reasoningControlForModel(modelId) !== 'glm') return undefined;
  return { thinking: { type: 'enabled' }, reasoning_effort: reasoningEffortForModel(modelId, effort) };
}

export function geminiThinkingConfig(modelId: string, effort: unknown) {
  const level = normalizeReasoningEffort(effort);
  if (reasoningControlForModel(modelId) === 'gemini-budget') {
    return { thinkingBudget: { low: 1024, medium: 4096, high: 8192 }[level] };
  }
  if (reasoningControlForModel(modelId) === 'gemini-level') {
    const levels = { low: 'LOW', medium: 'MEDIUM', high: 'HIGH' } as const;
    return { thinkingLevel: levels[level] };
  }
}

export function createOpenAIBuilderModel(config: ModelConfig, apiKey: string, effort: unknown, baseUrl?: string) {
  return new ChatOpenAI({
    model: config.modelString,
    apiKey,
    ...(baseUrl ? { configuration: { baseURL: baseUrl } } : {}),
    reasoning: { effort: normalizeReasoningEffort(effort) },
    useResponsesApi: true,
    streaming: false,
    disableStreaming: true,
    zdrEnabled: true,
    modelKwargs: { include: ['reasoning.encrypted_content'] },
  });
}
