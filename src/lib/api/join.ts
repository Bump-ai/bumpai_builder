import { apiClient, isApiEnabled } from "./client";

/**
 * Invitation acceptance (docs/pages/web-app/join.md, join-project.md). Without a
 * backend the token cannot be verified, so the flow reports an honest
 * "unavailable" outcome rather than fabricating a successful join.
 */
export type JoinResult =
  | { ok: true; workspaceId?: string; projectId?: string; projectName?: string }
  | { ok: false; unavailable?: boolean; message?: string };

interface JoinResponse {
  success?: boolean;
  error?: string;
  projectId?: string;
  projectName?: string;
  workspaceId?: string;
}

export async function joinWorkspace(token: string): Promise<JoinResult> {
  if (!isApiEnabled()) return { ok: false, unavailable: true };
  try {
    const res = await apiClient.post<JoinResponse>("/api/workspaces/join", { token });
    if (res?.success) return { ok: true, workspaceId: res.workspaceId };
    return { ok: false, message: res?.error || "Failed to join workspace" };
  } catch {
    return { ok: false, message: "An unexpected error occurred..." };
  }
}

export async function joinProject(token: string): Promise<JoinResult> {
  if (!isApiEnabled()) return { ok: false, unavailable: true };
  try {
    const res = await apiClient.post<JoinResponse>("/api/projects/share/join", { token });
    if (res?.success) return { ok: true, projectId: res.projectId, projectName: res.projectName };
    return { ok: false, message: res?.error || "Failed to join project" };
  } catch {
    return { ok: false, message: "An unexpected error occurred..." };
  }
}
