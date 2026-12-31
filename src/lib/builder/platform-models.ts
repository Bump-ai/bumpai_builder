export const OPENAI_PLATFORM_MODELS = [
  { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
  { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
  { id: "gpt-6-luna", label: "GPT-6 Luna" },
] as const;

export const GEMINI_PLATFORM_MODELS = [
  { id: "gemini-4-neon", label: "Gemini 4 Neon" },
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
] as const;

export const PLATFORM_MODELS = [...OPENAI_PLATFORM_MODELS, ...GEMINI_PLATFORM_MODELS] as const;
export const OPENAI_BYOK_MODELS = OPENAI_PLATFORM_MODELS.map(({ id, label }) => ({ id: `openai:${id}`, label }));

export const DEFAULT_MODEL_ID = PLATFORM_MODELS[0].id;
export const DEFAULT_MODEL_LABEL = PLATFORM_MODELS[0].label;

export const OPENCODE_DEEPSEEK_FLASH = { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" } as const;
export const NATIVE_DEEPSEEK_FLASH = { id: "deepseek:deepseek-flash", label: "DeepSeek V4.1 Flash" } as const;

const LEGACY_DEEPSEEK_MODELS: Readonly<Record<string, string>> = {
  "deepseek-v4-flash": OPENCODE_DEEPSEEK_FLASH.id,
  "deepseek:deepseek-v4-flash": NATIVE_DEEPSEEK_FLASH.id,
};

export function normalizeDeepSeekModelId(modelId: string): string {
  return Object.hasOwn(LEGACY_DEEPSEEK_MODELS, modelId) ? LEGACY_DEEPSEEK_MODELS[modelId] : modelId;
}

const RETIRED_GEMINI_MODELS = new Set([
  "gemini-3.7-flash",
  "gemini-3-flash",
  "gemini-3-flash-preview",
  "gemini-3.0-pro",
  "gemini-3.0-pro-preview",
  "gemini-3.1-pro",
  "gemini-3.1-pro-preview",
]);

const RETIRED_GEMINI_BYOK_MODELS = new Set([
  "gemini:gemini-3.7-flash",
  "gemini:gemini-3.6-flash",
  "gemini:gemini-3.5-flash",
  "gemini:gemini-3.5-flash-lite",
  "gemini:gemini-3.1-pro-preview",
  "gemini:gemini-3.1-pro-preview-customtools",
  "gemini:gemini-3.1-flash-lite",
  "gemini:gemini-3.1-flash-lite-preview",
  "gemini:gemini-3-flash-preview",
  "gemini:gemini-2.5-pro",
  "gemini:gemini-2.5-flash",
  "gemini:gemini-2.5-flash-lite",
  "gemini:gemini-pro-latest",
  "gemini:gemini-flash-latest",
  "gemini:gemini-flash-lite-latest",
]);

// These Gemini API endpoints support Builder's text responses and function calls.
// The prefix distinguishes customer credentials from the platform's model IDs.
export const GEMINI_BYOK_MODELS = [
  { id: "gemini:gemini-4-carbon", label: "Gemini 4 Carbon" },
  { id: "gemini:gemini-4-neon", label: "Gemini 4 Neon" },
  { id: "gemini:gemini-4-argon", label: "Gemini 4 Argon" },
  { id: "gemini:gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
  { id: "gemini:gemini-3.8-flash", label: "Gemini 3.8 Flash" },
] as const;

/** Keep an explicit supported choice; migrate retired platform preferences. */
export function normalizePlatformModelId(modelId?: string | null): string {
  if (!modelId) return DEFAULT_MODEL_ID;
  if (modelId === "gemini-4-carbon") return "gemini-4-neon";
  if (RETIRED_GEMINI_MODELS.has(modelId)) return "gemini-3.8-flash";
  if (RETIRED_GEMINI_BYOK_MODELS.has(modelId)) return "gemini:gemini-3.8-flash";
  return normalizeDeepSeekModelId(modelId);
}
