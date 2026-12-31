"use client";

import * as React from "react";
import { dataSetupStorageKey, parseDataSetupDraft } from "@/components/builder/data/data-setup-state";

export const backendSetupPreferenceKey = (projectId: string, feature: "data" | "auth") =>
  `bump_backend_setup:${projectId}:${feature}`;

/** This records setup intent, never the installation state of a generated app. */
export function useBackendSetupPreference(projectId: string, feature: "data" | "auth") {
  const key = backendSetupPreferenceKey(projectId, feature);
  const [preference, setPreference] = React.useState<{ key: string; enabled: boolean } | null>(null);
  React.useEffect(() => {
    let enabled = false;
    try {
      const saved = window.sessionStorage.getItem(key);
      enabled = saved === "on";
      if (saved === null && feature === "data") {
        const draft = parseDataSetupDraft(window.sessionStorage.getItem(dataSetupStorageKey(projectId)));
        // Preserve genuine setup work from before the opt-in screen existed.
        // An untouched default draft does not count as choosing to enable it.
        enabled = Boolean(draft && (draft.pending || draft.description.trim() || draft.accessMode !== "auto" || draft.copyExamples));
      }
    } catch { /* In-memory setup remains usable. */ }
    setPreference({ key, enabled });
  }, [key, feature, projectId]);
  const setEnabled = React.useCallback((enabled: boolean) => {
    try { window.sessionStorage.setItem(key, enabled ? "on" : "off"); } catch { /* Keep the current-tab preference. */ }
    setPreference({ key, enabled });
  }, [key]);
  return { enabled: preference?.key === key && preference.enabled, restored: preference?.key === key, setEnabled };
}
