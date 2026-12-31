import { normalizePlatformModelId, OPENAI_PLATFORM_MODELS } from "./platform-models";

export const REASONING_EFFORTS = ["low", "medium", "high"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];
export const DEFAULT_REASONING_EFFORT: ReasoningEffort = "low";

export function reasoningControlForModel(modelId?: string | null) {
  const id = normalizePlatformModelId(modelId);
  if (OPENAI_PLATFORM_MODELS.some(model => model.id === id || `openai:${model.id}` === id) || id === "gpt-5.6-luna") {
    return "openai";
  }
  if (id === "glm-5.3") return "glm";
  const geminiId = id.replace(/^gemini:/, "");
  if (/^gemini-[34](?:[.-])/.test(geminiId)) return "gemini-level";
  if (/^gemini-2\.5-(?:pro|flash)/.test(geminiId)) return "gemini-budget";
  return null;
}

export function normalizeReasoningEffort(effort: unknown): ReasoningEffort {
  return effort === "medium" || effort === "high" ? effort : DEFAULT_REASONING_EFFORT;
}

export function reasoningEffortsForModel(modelId: string): readonly ReasoningEffort[] {
  const control = reasoningControlForModel(modelId);
  if (control === "glm") return ["low", "high"];
  return control ? REASONING_EFFORTS : [];
}

export function reasoningEffortForModel(modelId: string, effort: unknown): ReasoningEffort {
  const normalized = normalizeReasoningEffort(effort);
  return reasoningEffortsForModel(modelId).includes(normalized) ? normalized : DEFAULT_REASONING_EFFORT;
}
