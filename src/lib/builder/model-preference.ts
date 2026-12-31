import { DEFAULT_MODEL_ID, normalizePlatformModelId } from "./platform-models";

const preferenceKey = "bumpai_model_preference";

export function readBuilderModelPreference(storage?: Pick<Storage, "getItem">): string {
  try {
    const preferences = storage ?? window.localStorage;
    const preferred = preferences.getItem(preferenceKey);
    if (preferred) return normalizePlatformModelId(preferred);

    // The old composer persisted Carbon on mount even when the user had never
    // selected a model. Preserve the Sol default for those implicit selections.
    const previous = preferences.getItem("bumpai_model");
    return previous === "gemini-4-carbon" ? DEFAULT_MODEL_ID : normalizePlatformModelId(previous);
  } catch {
    return DEFAULT_MODEL_ID;
  }
}

export function saveBuilderModelPreference(model: string) {
  try {
    window.localStorage.setItem(preferenceKey, model);
  } catch {
    // The current composer choice still works without browser storage.
  }
}
