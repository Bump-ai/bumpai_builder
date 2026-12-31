import type { BuilderSourceBundle, BuilderTask, BuilderVirtualFile, Checkpoint, CustomDomain, FileNode, ProjectFile } from "@/types";
import { ApiError, apiClient, isApiEnabled, unwrapData, withFallback } from "./client";
import { authenticatedBuilderFetch, getBuilderAccessToken, getCachedBuilderAccessToken } from "./authenticated-fetch";
import { runHistoryCache, runCacheScope } from "../builder/run-history-cache";
import {
  addSessionCheckpoint,
  clearSessionMessages,
  getSessionCheckpoints,
  removeSessionCheckpoint,
} from "@/lib/session-builder";
import { normalizeProjectFileResponse, normalizeTasks } from "@/lib/builder/wire-normalizer";
import { projectExportFilenameFromDisposition } from "./project-export-response";

const BUILDER_MOCK_BASE = process.env.NEXT_PUBLIC_BUILDER_MOCK_URL || "http://127.0.0.1:3001";
const isBuilderServerMock = () => process.env.NEXT_PUBLIC_BUILDER_BACKEND === "server-mock";
const isWebAppBuilder = () =>
  process.env.NEXT_PUBLIC_BUILDER_BACKEND !== "server-mock" &&
  process.env.NEXT_PUBLIC_BUILDER_BACKEND !== "browser-mock";

async function mockBuilderRequest<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${BUILDER_MOCK_BASE}${path}`, options);
  if (!response.ok) throw new Error(`Builder mock request failed: ${response.status}`);
  return (await response.json()) as T;
}

/**
 * Builder data (docs/pages/web-app/builder.md). Files, tasks, and checkpoints
 * are produced live by the agent over a WebSocket in production; here they come
 * from REST reads and render their documented empty/idle states until a backend
 * and agent session are connected. Nothing is fabricated.
 */
export function getFileTree(projectId: string): Promise<FileNode[]> {
  if (isBuilderServerMock()) {
    return mockBuilderRequest<BuilderVirtualFile[]>(`/api/mock/projects/${projectId}/files`).then((files) =>
      files.map((file) => ({
        name: file.path.split("/").pop() || file.path,
        path: file.path,
        type: "file" as const,
      })),
    );
  }
  // The existing Web-App backend delivers its hierarchical file tree through
  // `projectfilesupdate`; it intentionally has no GET /projects/:id/files.
  if (isWebAppBuilder()) return Promise.resolve([]);
  return withFallback(() => apiClient.get<FileNode[]>(`/api/projects/${projectId}/files`), []);
}

export function readFile(projectId: string, path: string): Promise<ProjectFile | null> {
  if (isBuilderServerMock()) {
    return mockBuilderRequest<BuilderVirtualFile>(`/api/mock/projects/${projectId}/files/read`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    }).then((file) => ({
      path: file.path,
      name: file.path.split("/").pop() || file.path,
      content: file.content,
      language: file.language,
    }));
  }
  return withFallback(
    () =>
      apiClient
        .post<unknown>(`/api/projects/${projectId}/files/read`, { path })
        .then((response) => normalizeProjectFileResponse(path, response)),
    null,
  );
}

export interface ProjectDiagnostics {
  status: 'sleeping' | 'checking' | 'healthy' | 'error' | 'unavailable';
  revision?: string;
  errors: string[];
}

export function getProjectDiagnostics(projectId: string): Promise<ProjectDiagnostics> {
  return apiClient.get(`/api/projects/${projectId}/diagnostics`);
}

export function saveProjectFile(projectId: string, path: string, content: string, expectedContent: string): Promise<{ content: string; durable: boolean }> {
  return apiClient.post(`/api/projects/${projectId}/files/save`, { path, content, expectedContent });
}

export interface BuilderRunDetails {
  durationMs: number;
  outcome: 'completed' | 'cancelled' | 'failed';
  creditsUsed?: number;
  platformCreditValueUsd?: number;
  feedback?: 'like' | 'dislike';
  beforeCheckpointId?: string;
  afterCheckpointId?: string;
  previewId?: string;
  previewOutdated?: boolean;
  changes: { path: string; action: 'create' | 'edit' | 'delete' }[];
  timeline: import("../builder/run-timeline").RunTimelineEntry[];
  sourceUnavailable?: boolean;
  truncated?: boolean;
  prefetchedDiffs?: Record<string, BuilderRunDiff>;
}
export type BuilderRunDiff = {
  hunks: { oldStart: number; newStart: number; oldLines: number; newLines: number; lines: string[] }[];
  added: number;
  removed: number;
  changed: number;
  nextCursor?: string;
  grouped?: boolean;
};

const runUrl = (projectId: string, requestId: string) =>
  `/api/projects/${encodeURIComponent(projectId)}/runs/${encodeURIComponent(requestId)}`;
const runDetailsUrl = (projectId: string, requestId: string, details: boolean) =>
  `${runUrl(projectId, requestId)}?includeDiffs=${details ? 'details' : '1'}`;

export function cachedBuilderRun(projectId: string, requestId: string): BuilderRunDetails | undefined {
  if (requestId.startsWith('direct-code-')) return;
  const scope = runCacheScope(getCachedBuilderAccessToken());
  if (!scope) return;
  runHistoryCache.setScope(scope);
  return (runHistoryCache.peek(runDetailsUrl(projectId, requestId, true)) ??
    runHistoryCache.peek(runDetailsUrl(projectId, requestId, false))) as BuilderRunDetails | undefined;
}

export async function getBuilderRun(projectId: string, requestId: string, signal?: AbortSignal, details = false) {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const url = runDetailsUrl(projectId, requestId, details);
  if (requestId.startsWith('direct-code-')) return apiClient.get<BuilderRunDetails>(url, { signal });
  const load = () => apiClient.get<BuilderRunDetails>(url);
  if (typeof window === "undefined") return load();
  const scope = runCacheScope(await getBuilderAccessToken());
  if (!scope) return load();
  runHistoryCache.setScope(scope);
  if (!details) {
    const expanded = runHistoryCache.peek(runDetailsUrl(projectId, requestId, true));
    if (expanded) return expanded as BuilderRunDetails;
  }
  return runHistoryCache.get(url, load, details) as Promise<BuilderRunDetails>;
}

export async function getBuilderRunSummary(projectId: string, requestId: string) {
  const summary = await apiClient.get<BuilderRunDetails>(`${runUrl(projectId, requestId)}?summary=1`);
  const cached = cachedBuilderRun(projectId, requestId);
  if (cached) cached.previewId = summary.previewId;
  return summary;
}

export async function setBuilderRunFeedback(projectId: string, requestId: string, feedback: 'like' | 'dislike' | null,
  details?: Pick<import("../builder/run-feedback").RunFeedbackInput, "reasons" | "comment">) {
  const result = await apiClient.put<{ feedback: 'like' | 'dislike' | null }>(`${runUrl(projectId, requestId)}/feedback`, { feedback, ...details });
  const cached = cachedBuilderRun(projectId, requestId);
  if (cached) cached.feedback = result.feedback ?? undefined;
  return result;
}

export async function getBuilderRunDiff(projectId: string, requestId: string, path: string, signal?: AbortSignal, cursor?: string): Promise<BuilderRunDiff> {
  if (!cursor && !requestId.startsWith('direct-code-')) {
    const cached = cachedBuilderRun(projectId, requestId)?.prefetchedDiffs;
    if (cached && Object.hasOwn(cached, path)) return cached[path];
    // Share the Details request when a row opens before the medium diffs arrive.
    const details = await getBuilderRun(projectId, requestId, signal, true).catch(() => undefined);
    const prefetched = details?.prefetchedDiffs;
    if (prefetched && Object.hasOwn(prefetched, path)) return prefetched[path];
  }
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const params = new URLSearchParams({ path });
  if (cursor) params.set('cursor', cursor);
  const url = `${runUrl(projectId, requestId)}?${params}`;
  if (requestId.startsWith('direct-code-')) return apiClient.get<BuilderRunDiff>(url, { signal });
  const scope = runCacheScope(await getBuilderAccessToken());
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  if (!scope) return apiClient.get<BuilderRunDiff>(url, { signal });
  runHistoryCache.setScope(scope);
  return runHistoryCache.get(url, () => apiClient.get<BuilderRunDiff>(url), true) as Promise<BuilderRunDiff>;
}

export function getBuilderRunImage(projectId: string, requestId: string, path: string, signal?: AbortSignal) {
  return apiClient.get<{ src: string }>(`${runUrl(projectId, requestId)}?image=${encodeURIComponent(path)}`, { signal });
}

/** Read the latest filtered GCS checkpoint without allocating a Vite runner. */
export function getSourceBundle(projectId: string): Promise<BuilderSourceBundle | null> {
  if (isBuilderServerMock()) return Promise.resolve(null);
  return withFallback(
    () => apiClient.get<BuilderSourceBundle>(`/api/projects/${projectId}/source-bundle`),
    null,
  ).catch((error) => {
    // A new project's initial checkpoint is copied in the background. The
    // source panel may ask for it before that copy finishes.
    if (error instanceof ApiError && error.status === 409) return null;
    throw error;
  });
}

export function getTasks(projectId: string): Promise<BuilderTask[]> {
  if (isBuilderServerMock()) return mockBuilderRequest(`/api/mock/projects/${projectId}/tasks`);
  return withFallback(
    () =>
      apiClient.get<unknown>(`/api/projects/${projectId}/tasks`).then((response) => {
        const wrapped = response as { tasks?: unknown };
        return normalizeTasks(wrapped.tasks ?? response);
      }),
    [],
  );
}

export function getCheckpoints(projectId: string): Promise<Checkpoint[]> {
  if (isBuilderServerMock()) return mockBuilderRequest(`/api/mock/projects/${projectId}/checkpoints`);
  if (!isApiEnabled()) return Promise.resolve(getSessionCheckpoints(projectId));
  return withFallback(
    () =>
      apiClient.get<unknown>(`/api/projects/${projectId}/checkpoints`).then((response) => {
        const raw = response as { checkpoints?: unknown };
        const source = raw.checkpoints ?? unwrapData<unknown[]>(response);
        if (!Array.isArray(source)) return [];
        return source.flatMap((value) => {
          if (!value || typeof value !== "object") return [];
          const checkpoint = value as Record<string, unknown>;
          const id =
            (typeof checkpoint.id === "string" && checkpoint.id) ||
            null;
          if (!id) return [];
          const createdAt =
            (typeof checkpoint.createdAt === "string" && checkpoint.createdAt) ||
            (typeof checkpoint.timestamp === "string" && checkpoint.timestamp) ||
            new Date().toISOString();
          return [{
            id,
            title:
              (typeof checkpoint.title === "string" && checkpoint.title) ||
              (typeof checkpoint.name === "string" && checkpoint.name) ||
              "Saved checkpoint",
            createdAt,
          }];
        });
      }),
    [],
  );
}

export function createCheckpoint(projectId: string, title: string): Promise<Checkpoint | null> {
  if (!isApiEnabled()) return Promise.resolve(addSessionCheckpoint(projectId, title));
  return withFallback(
    () => apiClient.post<Checkpoint>(`/api/projects/${projectId}/checkpoints`, { title }),
    null,
  );
}

/**
 * Restore a checkpoint. Production returns a durable operation ID and this
 * resolves only when that exact operation succeeds, so an unrelated project
 * `active` state cannot produce a false success toast.
 */
export async function restoreCheckpoint(projectId: string, checkpointId: string, replayOfRequestId?: string): Promise<string | undefined> {
  if (isBuilderServerMock()) {
    await mockBuilderRequest(`/api/mock/projects/${projectId}/checkpoints/${checkpointId}/restore`, { method: "POST" });
    return;
  }
  if (!isApiEnabled()) return;
  const started = await apiClient.post<{ operationId?: unknown }>(`/api/projects/${projectId}/checkpoints/${checkpointId}/restore`, { replayOfRequestId });
  const operationId = typeof started?.operationId === "string" ? started.operationId : "";
  if (!operationId) throw new Error("The server did not return a checkpoint restore operation.");

  const deadline = Date.now() + 6 * 60_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const response = await apiClient.get<unknown>(`/api/projects/${projectId}`);
    const wrapper = response as { project?: unknown };
    const project = wrapper.project && typeof wrapper.project === "object"
      ? wrapper.project as Record<string, unknown>
      : {};
    if (project.checkpointRestoreOperationId !== operationId) {
      throw new Error("The checkpoint restore operation was replaced. Refresh History and try again.");
    }
    if (project.checkpointRestoreStatus === "succeeded") return operationId;
    if (project.checkpointRestoreStatus === "failed") {
      const code = typeof project.checkpointRestoreErrorCode === "string"
        ? project.checkpointRestoreErrorCode
        : "RESTORE_FAILED";
      if (code === "RESTORE_CAPACITY") throw new Error("No development runner is currently available. Please try again shortly.");
      if (code === "RESTORE_TIMEOUT") throw new Error("The development environment did not become ready in time. Please retry.");
      if (code === "RESTORE_ARTIFACT") throw new Error("This checkpoint could not be verified. Choose another checkpoint or retry.");
      throw new Error("The checkpoint could not be restored. Please try again.");
    }
    if (project.status === "deleted") throw new Error("The project was deleted while restoring.");
  }
  throw new Error("Checkpoint restoration is still running. Refresh History to check its status.");
}

export async function deleteCheckpoint(projectId: string, checkpointId: string): Promise<void> {
  if (isBuilderServerMock()) {
    await mockBuilderRequest(`/api/mock/projects/${projectId}/checkpoints/${checkpointId}`, { method: "DELETE" });
    return;
  }
  if (!isApiEnabled()) return removeSessionCheckpoint(projectId, checkpointId);
  await apiClient.delete(`/api/projects/${projectId}/checkpoints/${checkpointId}`);
}

/** Download the owner-authorized, user-facing ZIP source archive. */
export async function downloadProjectCode(projectId: string): Promise<{ blob: Blob; filename: string }> {
  const response = await authenticatedBuilderFetch(`/api/project/export/${projectId}`, {
    method: "GET",
    cache: "no-store",
    headers: { Accept: "application/zip" },
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
    throw new Error(typeof payload?.error === "string" ? payload.error : `Project export failed (${response.status}).`);
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/zip")) {
    throw new Error("The export service returned an invalid archive.");
  }
  return {
    blob: await response.blob(),
    filename: projectExportFilenameFromDisposition(
      response.headers.get("content-disposition"),
      `bumpai-project-${projectId}.zip`,
    ),
  };
}

export async function clearMemory(projectId: string): Promise<void> {
  if (isBuilderServerMock()) {
    await mockBuilderRequest("/api/mock/clear-memory", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId }),
    });
    return;
  }
  if (!isApiEnabled()) return clearSessionMessages(projectId);
  await apiClient.post("/api/clear-memory", { projectId });
}

// ── Publish / deploy (docs/pages/web-app/deploy.md) ──────────────────────
export function checkSubdomain(subdomain: string): Promise<{ available: boolean; suggestion?: string }> {
  // No registry to check against locally — a valid-format subdomain is free.
  if (!isApiEnabled()) return Promise.resolve({ available: true });
  return withFallback(
    () => apiClient.get<{ available: boolean; suggestion?: string }>(`/api/projects/check-subdomain?subdomain=${encodeURIComponent(subdomain)}`),
    { available: false },
  );
}

export async function publishProject(
  projectId: string,
  subdomain: string,
): Promise<string | null> {
  if (!isApiEnabled()) return null;
  const response = await apiClient.post<{ publishedUrl?: unknown }>(
    `/api/projects/${projectId}/publish`,
    { publishedSubdomain: subdomain },
  );
  return typeof response.publishedUrl === "string" ? response.publishedUrl : null;
}

export async function updatePublishVisibility(
  projectId: string,
  visibility: string,
  allowedMembers: string[],
): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.patch(`/api/projects/${projectId}/publish-visibility`, { visibility, allowedMembers });
}

export async function addCustomDomain(
  projectId: string,
  domain: string,
): Promise<{
  status: "pending" | "active" | "failed";
  verification: Array<{ type: string; name: string; value: string }>;
  routing: { type: "CNAME"; name: string; value: string };
  authentication?: CustomDomain["authentication"];
} | null> {
  if (!isApiEnabled()) return null;
  const response = await apiClient.post<{
    status?: unknown;
    domain?: unknown;
    verification?: Array<{ type?: unknown; name?: unknown; value?: unknown }>;
    routing?: { type?: unknown; name?: unknown; value?: unknown };
    authentication?: CustomDomain["authentication"];
  }>(`/api/domains/${projectId}`, { domain });
  const status =
    response.status === "active" || response.status === "failed"
      ? response.status
      : "pending";
  return {
    status,
    authentication: response.authentication,
    verification: (response.verification ?? []).flatMap((item) =>
      typeof item.name === "string" && typeof item.value === "string"
        ? [{ type: typeof item.type === "string" ? item.type : "TXT", name: item.name, value: item.value }]
        : [],
    ),
    routing: {
      type: "CNAME",
      name: typeof response.routing?.name === "string" ? response.routing.name : domain,
      value: typeof response.routing?.value === "string" ? response.routing.value : "",
    },
  };
}

export async function removeCustomDomain(projectId: string): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.delete(`/api/domains/${projectId}`);
}

export function checkDomainStatus(projectId: string): Promise<{
  status: "pending" | "active" | "failed";
  verification?: Array<{ type: string; name: string; value: string }>;
  routing?: { type: "CNAME"; name: string; value: string };
  authentication?: CustomDomain["authentication"];
} | null> {
  // Verification runs on the backend; nothing to poll locally.
  return withFallback(() => apiClient.get<{ status: "pending" | "active" | "failed" }>(`/api/domains/${projectId}/status`), null);
}
