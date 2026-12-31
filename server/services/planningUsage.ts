import mongoose, { Schema } from 'mongoose';
import { getModelConfig } from '../config/llm_models.js';
import { calculateCost } from '../models/TokenUsage.mongoose.js';

const schema = new Schema({
  projectId: { type: Schema.Types.ObjectId, index: true },
  timestamp: { type: Date, required: true, index: true },
  modelName: String, providerMode: String, inputTokens: Number, outputTokens: Number,
  cachedTokens: Number, totalTokens: Number, cost: Number, usageSource: String,
}, { versionKey: false });
const Calls = mongoose.models.OperationalPlanningCall || mongoose.model('OperationalPlanningCall',schema,'operationalPlanningCalls');

type Usage = { input_tokens?: number; output_tokens?: number; input_token_details?: {cache_read?: number; over_200k?: number; cache_read_over_200k?: number} };
export function recordPlanningUsage(projectId: string | undefined, modelId: string, usage?: Usage) {
  if (!projectId || !/^[a-f\d]{24}$/i.test(projectId) || !usage || !Number.isSafeInteger(usage.input_tokens) || !Number.isSafeInteger(usage.output_tokens)) return;
  const input = usage.input_tokens!, output = usage.output_tokens!;
  const cached = usage.input_token_details?.cache_read ?? 0;
  const mode = getModelConfig(modelId).requiresUserKey ? 'byok' : 'platform';
  const timestamp = new Date();
  // Planning has no credit settlement. Its provider receipts are independent
  // of generation billing and never store the prompt or the provider credential.
  void Calls.create({ projectId, timestamp, modelName: modelId, providerMode: mode,
    usageSource: 'plan', inputTokens: input, outputTokens: output, cachedTokens: cached, totalTokens: input + output,
    cost: mode === 'byok' ? 0 : calculateCost(modelId, input, output, cached,
      usage.input_token_details?.over_200k ?? (input > 200000 ? input : 0),
      usage.input_token_details?.cache_read_over_200k ?? (input > 200000 ? cached : 0), timestamp),
  }).catch(() => console.warn('[Operations] Planning usage unavailable'));
}
