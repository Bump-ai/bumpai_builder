/**
 * Model access rules shared by the dashboard's early gate and the websocket
 * handler.  Keep this module free of React, Next, and server-only imports so
 * both bundles can use the same policy and user-facing error codes.
 */

import { normalizePlatformModelId, OPENAI_PLATFORM_MODELS } from "./platform-models";

export type ModelAccessProvider = "gemini" | "openai" | "opencode" | "ollama" | "deepseek";
export type ModelAccessPlan = "free" | "solo" | "team";

export type ModelAccessErrorCode =
  | "BYOK_REQUIRES_PAID_PLAN"
  | "PROVIDER_KEY_REQUIRED";

export interface ModelAccessRequirement {
  provider: ModelAccessProvider;
  requiresUserKey: boolean;
  requiresPaidPlan: boolean;
}

export interface ModelAccessCheckInput {
  modelId?: string | null;
  planId?: ModelAccessPlan | null;
  subscriptionStatus?: string | null;
  hasApiKey?: boolean;
  selectedKeyProvider?: ModelAccessProvider | null;
  /** Legacy projects have no workspace subscription and historically allow BYOK. */
  enforcePaidPlan?: boolean;
  requirement?: Partial<ModelAccessRequirement>;
}

export interface SelectableApiKey {
  id: string;
  provider: ModelAccessProvider;
  isDefault?: boolean;
}

export interface ModelAccessFailure {
  ok: false;
  code: ModelAccessErrorCode;
  message: string;
}

export interface ModelAccessSuccess {
  ok: true;
  requirement: ModelAccessRequirement;
}

export type ModelAccessResult = ModelAccessSuccess | ModelAccessFailure;

const PROVIDER_LABELS: Record<ModelAccessProvider, string> = {
  gemini: "Gemini",
  openai: "OpenAI",
  opencode: "OpenCode",
  ollama: "Ollama",
  deepseek: "DeepSeek",
};

export function providerForModelId(modelId?: string | null): ModelAccessProvider {
  const id = normalizePlatformModelId(modelId).toLowerCase();
  if (id.startsWith("openai:") || OPENAI_PLATFORM_MODELS.some(model => model.id === id)) return "openai";
  if (id.startsWith("gemini")) return "gemini";
  if (id.startsWith("ollama:")) return "ollama";
  if (id.startsWith("deepseek:")) return "deepseek";
  return "opencode";
}

/**
 * Keep the selected BYOK key aligned with the current model after keys are
 * loaded for the signed-in account. A browser-persisted key ID can be absent
 * or belong to a different account, so fall back to a matching saved key.
 */
export function resolveModelApiKeyId(
  keys: readonly SelectableApiKey[],
  modelId?: string | null,
  selectedKeyId?: string | null,
): string | null {
  const provider = providerForModelId(modelId);
  if (!getModelAccessRequirement(modelId).requiresUserKey) return null;

  const selected = selectedKeyId
    ? keys.find((key) => key.id === selectedKeyId)
    : undefined;
  if (selected?.provider === provider) return selected.id;

  const matchingKeys = keys.filter((key) => key.provider === provider);
  return matchingKeys.find((key) => key.isDefault)?.id ?? matchingKeys[0]?.id ?? null;
}

export function getModelAccessRequirement(modelId?: string | null): ModelAccessRequirement {
  const provider = providerForModelId(modelId);
  const requiresUserKey = provider === "gemini" || provider === "openai"
    ? String(modelId).startsWith(`${provider}:`)
    : true;
  return {
    provider,
    requiresUserKey,
    requiresPaidPlan: requiresUserKey,
  };
}

export function getModelProviderLabel(provider: ModelAccessProvider): string {
  return PROVIDER_LABELS[provider];
}

export function checkModelAccess(input: ModelAccessCheckInput): ModelAccessResult {
  const inferred = getModelAccessRequirement(input.modelId);
  const requirement: ModelAccessRequirement = {
    ...inferred,
    ...input.requirement,
    provider: input.requirement?.provider ?? inferred.provider,
  };

  if (!requirement.requiresUserKey) return { ok: true, requirement };

  const hasMatchingKey = Boolean(input.hasApiKey)
    && (!input.selectedKeyProvider || input.selectedKeyProvider === requirement.provider);
  const paidPlanRequired = input.enforcePaidPlan !== false && (
    input.planId === "free"
    || !input.planId
    || !["active", "trialing"].includes(String(input.subscriptionStatus ?? ""))
  );

  if (paidPlanRequired && !hasMatchingKey) {
    return {
      ok: false,
      code: "BYOK_REQUIRES_PAID_PLAN",
      message: `This ${getModelProviderLabel(requirement.provider)} model requires your API key and an active Solo or Team plan. Add the key and upgrade your plan, or switch to Bump AI.`,
    };
  }

  if (paidPlanRequired) {
    return {
      ok: false,
      code: "BYOK_REQUIRES_PAID_PLAN",
      message: "BYOK models are available on active Solo and Team plans. Upgrade your plan or switch to Bump AI.",
    };
  }

  if (!hasMatchingKey) {
    return {
      ok: false,
      code: "PROVIDER_KEY_REQUIRED",
      message: `Add a ${getModelProviderLabel(requirement.provider)} API key before using this model, or switch to Bump AI.`,
    };
  }

  return { ok: true, requirement };
}
