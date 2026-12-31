import { normalizePlatformModelId } from "./platform-models";
import { DEFAULT_REASONING_EFFORT, reasoningEffortForModel, type ReasoningEffort } from "./reasoning-effort";

function preferenceKey(model: string) {
  return `bumpai_reasoning_effort:${normalizePlatformModelId(model).replace(/^(openai|gemini):/, "")}`;
}

export function readReasoningPreference(model: string): ReasoningEffort {
  try {
    return reasoningEffortForModel(model, window.localStorage.getItem(preferenceKey(model)));
  } catch {
    return DEFAULT_REASONING_EFFORT;
  }
}

export function saveReasoningPreference(model: string, effort: ReasoningEffort) {
  try {
    window.localStorage.setItem(preferenceKey(model), effort);
  } catch {
    // The current composer selection still works when browser storage is unavailable.
  }
}
