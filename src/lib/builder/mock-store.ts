import type { BuilderConversationSnapshot } from "@/types";

const STORAGE_VERSION = 1;
const keyFor = (projectId: string) => `bump_mock_builder_v${STORAGE_VERSION}_${projectId}`;

export function emptyMockSnapshot(projectId: string): BuilderConversationSnapshot {
  return {
    projectId,
    messages: [],
    historyLoaded: true,
    files: [],
    references: [],
    preview: null,
    phase: "idle",
    activeRequestId: null,
    error: null,
    updatedAt: new Date().toISOString(),
    projectStatus: "active",
    connectionStatus: "connected",
    podStatus: "ready",
    hasSuccessfulBuild: false,
    previewMode: "none",
    staticPreviewUrl: null,
    livePreviewUrl: null,
    isServerRestarting: false,
    buildDetected: false,
    tasks: [],
    eventLog: [],
    mode: "build",
    planState: {
      status: "idle",
      prompt: "",
      questions: [],
      answers: {},
      plan: null,
      revision: 0,
    },
  };
}

export function loadMockSnapshot(projectId: string): BuilderConversationSnapshot {
  if (typeof window === "undefined") return emptyMockSnapshot(projectId);
  try {
    const raw = window.sessionStorage.getItem(keyFor(projectId));
    if (!raw) return emptyMockSnapshot(projectId);
    const stored = JSON.parse(raw) as BuilderConversationSnapshot;
    const interrupted = stored.activeRequestId !== null;
    return {
      ...emptyMockSnapshot(projectId),
      ...stored,
      projectId,
      activeRequestId: null,
      phase: interrupted ? "cancelled" : stored.phase,
      messages: (stored.messages ?? []).map((message) => ({
        ...message,
        isStreaming: false,
        activity:
          interrupted && message.activity?.status === "running"
            ? { ...message.activity, status: "cancelled", detail: "Interrupted by page reload" }
            : message.activity,
      })),
    };
  } catch {
    return emptyMockSnapshot(projectId);
  }
}

export function saveMockSnapshot(snapshot: BuilderConversationSnapshot): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      keyFor(snapshot.projectId),
      JSON.stringify({ ...snapshot, updatedAt: new Date().toISOString() }),
    );
  } catch {
    // Large reference images can exceed sessionStorage in some browsers. The
    // in-memory conversation remains usable even if persistence is unavailable.
  }
}
