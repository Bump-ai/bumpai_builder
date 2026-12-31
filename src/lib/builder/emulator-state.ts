import type {
  BuilderConnectionStatus,
  BuilderGenerationPhase,
  BuilderPodStatus,
  BuilderPreviewMode,
  BuilderProjectStatus,
} from "@/types";

export type EmulatorState =
  | "idle"
  | "initializing"
  | "connecting"
  | "generating"
  | "building"
  | "fixing"
  | "preparing"
  | "restoring"
  | "ready"
  | "error";

export interface EmulatorStateInput {
  phase: BuilderGenerationPhase;
  projectStatus?: BuilderProjectStatus;
  connectionStatus?: BuilderConnectionStatus;
  podStatus?: BuilderPodStatus;
  previewMode?: BuilderPreviewMode;
  hasSuccessfulBuild?: boolean;
  hasPreview: boolean;
  hasActiveRequest: boolean;
  hasConversationOnlyRequest?: boolean;
  isServerRestarting?: boolean;
  hasError: boolean;
}

/**
 * Mirrors the original Builder Emulator's overlay priority. In particular,
 * an existing successful static preview survives pod boot/reconnect, while a
 * first build stays covered until the first successful live URL is available.
 */
export function resolveEmulatorState({
  phase,
  projectStatus,
  connectionStatus,
  podStatus,
  hasSuccessfulBuild = false,
  hasPreview,
  hasActiveRequest,
  hasConversationOnlyRequest = false,
  isServerRestarting = false,
  hasError,
}: EmulatorStateInput): EmulatorState {
  if (projectStatus === "restoring" || phase === "restoring") return "restoring";
  if (!hasActiveRequest && (hasError || phase === "failed" && !hasConversationOnlyRequest)) return hasSuccessfulBuild && hasPreview ? "ready" : "error";
  if (projectStatus === "creating" && !hasSuccessfulBuild) return "initializing";

  // The agent may answer a question without touching the app. Runner startup
  // and chat errors are not preview progress or preview failures.
  if (hasConversationOnlyRequest && !hasError) return hasPreview ? "ready" : "idle";

  if (hasActiveRequest) {
    if (phase === "fixing") return "fixing";
    if (phase === "building") return "building";
    if (phase === "preparing") return "preparing";
    if (phase === "analyzing" || phase === "generating") return "generating";
  }

  // A failed follow-up verification must not hide a previously published
  // preview. The detailed failure remains visible in chat while the last known
  // good static preview stays usable. First-build failures still use the error
  // state because there is no safe preview to preserve.
  if (hasError || phase === "failed") {
    return hasSuccessfulBuild && hasPreview ? "ready" : "error";
  }

  if (isServerRestarting && !hasPreview) return "preparing";

  // A fresh Builder connection is passive: it does not allocate a runner until
  // the creator sends a build request. A stopped pod alone is not progress.
  if (!hasActiveRequest && !hasSuccessfulBuild && !hasPreview && connectionStatus === "connected") {
    return "idle";
  }

  if (!hasSuccessfulBuild && podStatus !== "ready") {
    return podStatus === "booting" ? "preparing" : "connecting";
  }

  if (!hasPreview) {
    if (
      connectionStatus === "connecting" ||
      connectionStatus === "authenticating" ||
      connectionStatus === "reconnecting" ||
      connectionStatus === "disconnected"
    ) {
      return "connecting";
    }
    return "idle";
  }

  // A previously built app remains visible while its pod wakes or reconnects.
  return "ready";
}
