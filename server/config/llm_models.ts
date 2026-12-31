// File: server/config/llm_models.ts

import {
  DEFAULT_MODEL_ID,
  GEMINI_BYOK_MODELS,
  GEMINI_PLATFORM_MODELS,
  OPENAI_PLATFORM_MODELS,
  OPENCODE_DEEPSEEK_FLASH,
  NATIVE_DEEPSEEK_FLASH,
  normalizePlatformModelId,
} from '../../src/lib/builder/platform-models.js';

export type ModelProvider = 'gemini' | 'openai' | 'opencode' | 'ollama' | 'deepseek';
export type ModelProtocol = 'gemini' | 'chat_completions' | 'responses' | 'messages';

export interface ModelConfig {
  id: string;
  name: string;
  modelString: string;
  streaming: boolean;
  requiresUserKey: boolean;
  provider: ModelProvider;
  protocol: ModelProtocol;
  supportsImageInput?: boolean;
}

const gemini = (id: string, name: string): ModelConfig => ({
  id, name, modelString: id, streaming: true, requiresUserKey: false,
  provider: 'gemini', protocol: 'gemini', supportsImageInput: true,
});

const openCode = (
  id: string,
  name: string,
  protocol: Exclude<ModelProtocol, 'gemini'>,
  supportsImageInput: boolean | undefined,
): ModelConfig => ({
  id, name, modelString: id, streaming: true, requiresUserKey: true,
  provider: 'opencode', protocol, supportsImageInput,
});

const ollama = (modelString: string, name: string, supportsImageInput?: boolean): ModelConfig => ({
  id: `ollama:${modelString}`,
  name,
  modelString,
  streaming: true,
  requiresUserKey: true,
  provider: 'ollama',
  protocol: 'chat_completions',
  supportsImageInput,
});

const deepSeek = (modelString: string, name: string, supportsImageInput = false): ModelConfig => ({
  id: `deepseek:${modelString}`,
  name,
  modelString,
  streaming: true,
  requiresUserKey: true,
  provider: 'deepseek',
  protocol: 'chat_completions',
  supportsImageInput,
});

export const AVAILABLE_MODELS = {
  GEMINI_4_NEON: gemini(GEMINI_PLATFORM_MODELS[0].id, GEMINI_PLATFORM_MODELS[0].label),
  GEMINI_38_FLASH: gemini(GEMINI_PLATFORM_MODELS[1].id, GEMINI_PLATFORM_MODELS[1].label),
  // Input modalities from the OpenCode Go catalog, or the matching Zen model
  // when Go does not publish the older entry. Unverified routes can probe normally.
  GROK_45: openCode('grok-4.5', 'Grok 4.5', 'chat_completions', true),
  GPT_56_LUNA: openCode('gpt-5.6-luna', 'GPT 5.6 Luna', 'responses', true),
  GLM_53: openCode('glm-5.3', 'GLM-5.3', 'chat_completions', false),
  GLM_52: openCode('glm-5.2', 'GLM-5.2', 'chat_completions', false),
  GLM_51: openCode('glm-5.1', 'GLM-5.1', 'chat_completions', false),
  KIMI_K3: openCode('kimi-k3', 'Kimi K3', 'chat_completions', true),
  KIMI_K27_CODE: openCode('kimi-k2.7-code', 'Kimi K2.7 Code', 'chat_completions', true),
  KIMI_K26: openCode('kimi-k2.6', 'Kimi K2.6', 'chat_completions', true),
  DEEPSEEK_V4_PRO: openCode('deepseek-v4-pro', 'DeepSeek V4 Pro', 'chat_completions', false),
  DEEPSEEK_V41_FLASH: openCode(OPENCODE_DEEPSEEK_FLASH.id, OPENCODE_DEEPSEEK_FLASH.label, 'chat_completions', true),
  MIMO_V25: openCode('mimo-v2.5', 'MiMo-V2.5', 'chat_completions', true),
  MIMO_V25_PRO: openCode('mimo-v2.5-pro', 'MiMo-V2.5-Pro', 'chat_completions', false),
  MINIMAX_M3: openCode('minimax-m3', 'MiniMax M3', 'messages', true),
  MINIMAX_M27: openCode('minimax-m2.7', 'MiniMax M2.7', 'messages', false),
  MINIMAX_M25: openCode('minimax-m2.5', 'MiniMax M2.5', 'messages', false),
  QWEN_38_MAX: openCode('qwen3.8-max', 'Qwen3.8 Max', 'messages', true),
  QWEN_37_MAX: openCode('qwen3.7-max', 'Qwen3.7 Max', 'messages', undefined),
  QWEN_37_PLUS: openCode('qwen3.7-plus', 'Qwen3.7 Plus', 'messages', true),
  QWEN_36_PLUS: openCode('qwen3.6-plus', 'Qwen3.6 Plus', 'messages', true),
  HY3: openCode('hy3', 'Hy3', 'chat_completions', false),
  // From Ollama Cloud /api/show capabilities. Legacy tags without metadata
  // retain capability detection on invocation.
  OLLAMA_GLM_52: ollama('glm-5.2', 'GLM-5.2', false),
  OLLAMA_DEEPSEEK_V4_PRO_PREVIEW: ollama('deepseek-v4-pro:preview', 'DeepSeek V4 Pro Preview'),
  OLLAMA_MINIMAX_M27: ollama('minimax-m2.7', 'MiniMax M2.7'),
  OLLAMA_QWEN_35_397B: ollama('qwen3.5:397b', 'Qwen3.5 397B'),
  OLLAMA_KIMI_K26: ollama('kimi-k2.6', 'Kimi K2.6', true),
  OLLAMA_DEEPSEEK_V4_FLASH_0731: ollama('deepseek-v4-flash:0731', 'DeepSeek V4 Flash 0731'),
  OLLAMA_GEMMA4_31B: ollama('gemma4:31b', 'Gemma 4 31B', true),
  OLLAMA_NEMOTRON_3_ULTRA: ollama('nemotron-3-ultra', 'Nemotron 3 Ultra', false),
  OLLAMA_NEMOTRON_3_SUPER: ollama('nemotron-3-super', 'Nemotron 3 Super', false),
  OLLAMA_DEEPSEEK_V4_FLASH_PREVIEW: ollama('deepseek-v4-flash:preview', 'DeepSeek V4 Flash Preview'),
  OLLAMA_NEMOTRON_3_NANO_30B: ollama('nemotron-3-nano:30b', 'Nemotron 3 Nano 30B'),
  OLLAMA_DEEPSEEK_V4_PRO_0813: ollama('deepseek-v4-pro:0813', 'DeepSeek V4 Pro 0813', false),
  OLLAMA_GPT_OSS_120B: ollama('gpt-oss:120b', 'GPT-OSS 120B', false),
  OLLAMA_MISTRAL_LARGE_3_675B: ollama('mistral-large-3:675b', 'Mistral Large 3 675B'),
  OLLAMA_GLM_51: ollama('glm-5.1', 'GLM-5.1'),
  OLLAMA_KIMI_K27_CODE: ollama('kimi-k2.7-code', 'Kimi K2.7 Code', true),
  OLLAMA_KIMI_K3: ollama('kimi-k3', 'Kimi K3', true),
  OLLAMA_MINIMAX_M3: ollama('minimax-m3', 'MiniMax M3', true),
  OLLAMA_GPT_OSS_20B: ollama('gpt-oss:20b', 'GPT-OSS 20B', false),
  DEEPSEEK_NATIVE_V41_FLASH: deepSeek(NATIVE_DEEPSEEK_FLASH.id.slice('deepseek:'.length), NATIVE_DEEPSEEK_FLASH.label, true),
  DEEPSEEK_NATIVE_V4_PRO: deepSeek('deepseek-v4-pro', 'DeepSeek V4 Pro'),
} as const satisfies Record<string, ModelConfig>;

export { DEFAULT_MODEL_ID };
export const DEFAULT_MODEL_STRING = DEFAULT_MODEL_ID;

const GEMINI_KEY_MODELS = new Map<string, ModelConfig>(
  GEMINI_BYOK_MODELS.map(({ id, label }) => [id, {
    ...gemini(id, label),
    modelString: id.slice('gemini:'.length),
    requiresUserKey: true,
  }]),
);

const OPENAI_MODELS = new Map<string, ModelConfig>(
  OPENAI_PLATFORM_MODELS.flatMap(({ id, label }) => [false, true].map(requiresUserKey => {
    const modelId = requiresUserKey ? `openai:${id}` : id;
    return [modelId, {
      id: modelId, name: label, modelString: id, streaming: false,
      requiresUserKey, provider: 'openai', protocol: 'responses', supportsImageInput: true,
    }];
  })),
);

export function normalizeModelId(modelId?: string | null): string {
  return normalizePlatformModelId(modelId);
}

export function findModelConfig(modelId?: string | null): ModelConfig | undefined {
  const normalized = normalizeModelId(modelId);
  return OPENAI_MODELS.get(normalized) ?? GEMINI_KEY_MODELS.get(normalized) ?? Object.values(AVAILABLE_MODELS).find(
    (candidate) => candidate.id === normalized || candidate.modelString === normalized,
  );
}

export function getModelConfig(modelId?: string | null): ModelConfig {
  return findModelConfig(modelId) ?? OPENAI_MODELS.get(DEFAULT_MODEL_ID)!;
}

export function platformModelKeyName(model: ModelConfig): 'OPENAI_API_KEY' | 'GEMINI_API_KEY' {
  return model.provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY';
}

export function getModelString(modelId?: string | null): string {
  return getModelConfig(modelId).modelString;
}

export function isSupportedModel(modelId?: string | null): boolean {
  return Boolean(findModelConfig(modelId));
}

export function isOpenCodeModel(modelId: string): boolean {
  return findModelConfig(modelId)?.provider === 'opencode';
}

export function isOllamaModel(modelId: string): boolean {
  return findModelConfig(modelId)?.provider === 'ollama';
}

export function getProviderDisplayName(provider: ModelProvider): string {
  const labels: Record<ModelProvider, string> = {
    gemini: 'Gemini',
    openai: 'OpenAI',
    opencode: 'OpenCode',
    ollama: 'Ollama',
    deepseek: 'DeepSeek',
  };
  return labels[provider];
}

export function isByokModel(modelId: string): boolean {
  return findModelConfig(modelId)?.requiresUserKey === true;
}
