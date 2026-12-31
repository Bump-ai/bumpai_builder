import type { SupabaseDataInstallationStatus } from "@/types/supabase-data";

export interface DataSetupConfig {
  description: string;
  accessMode: "auto" | "private" | "public_read" | "mixed";
  copyExamples: boolean;
}

export type DataSetupStep = 1 | 2 | 3 | 4;

export interface DataSetupPending {
  requestedAt: number;
  baselineStatus: SupabaseDataInstallationStatus["status"];
  baselineRevision: string | null;
  failed: boolean;
}

export interface DataSetupDraft extends DataSetupConfig {
  version: 1;
  step: DataSetupStep;
  pending: DataSetupPending | null;
}

export const DEFAULT_DATA_SETUP: DataSetupDraft = {
  version: 1,
  description: "",
  accessMode: "auto",
  copyExamples: false,
  step: 2,
  pending: null,
};

export const dataSetupStorageKey = (projectId: string) => `bump_supabase_data_setup:${projectId}`;

/** Restore only bounded setup choices and build identity, never row data or credentials. */
export function parseDataSetupDraft(raw: string | null): DataSetupDraft | null {
  if (!raw || raw.length > 12_000) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const draft = value as Record<string, unknown>;
    if (draft.version !== 1) return null;
    const accessMode = draft.accessMode === "private" || draft.accessMode === "public_read" || draft.accessMode === "mixed" ? draft.accessMode : "auto";
    const step: DataSetupStep = draft.step === 1 || draft.step === 3 || draft.step === 4 ? draft.step : 2;
    let pending: DataSetupPending | null = null;
    if (draft.pending && typeof draft.pending === "object" && !Array.isArray(draft.pending)) {
      const request = draft.pending as Record<string, unknown>;
      const status = request.baselineStatus;
      if (typeof request.requestedAt === "number" && Number.isFinite(request.requestedAt) && request.requestedAt > 0 &&
        (status === "not_installed" || status === "ready" || status === "needs_rebuild" || status === "unavailable")) {
        pending = {
          requestedAt: request.requestedAt,
          baselineStatus: status,
          baselineRevision: typeof request.baselineRevision === "string" && request.baselineRevision.length <= 200 ? request.baselineRevision : null,
          failed: request.failed === true,
        };
      }
    }
    return {
      version: 1,
      description: typeof draft.description === "string" ? draft.description.slice(0, 2000) : DEFAULT_DATA_SETUP.description,
      accessMode,
      copyExamples: (draft.accessMode === "auto" || draft.accessMode === "public_read" || draft.accessMode === "mixed") && draft.copyExamples === true,
      step,
      pending,
    };
  } catch { return null; }
}

export function isVerifiedDataSetup(installation: SupabaseDataInstallationStatus | null): boolean {
  return installation?.status === "ready" && installation.previewHasData === true && installation.previewVerified === true;
}

/** An old ready build cannot satisfy a newly accepted setup request. */
export function hasFreshDataSetupProof(pending: DataSetupPending, installation: SupabaseDataInstallationStatus | null): boolean {
  if (pending.failed || !isVerifiedDataSetup(installation)) return false;
  return Boolean(installation?.buildRevision && pending.baselineRevision !== installation.buildRevision);
}
