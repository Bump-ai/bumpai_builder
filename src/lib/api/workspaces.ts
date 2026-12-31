import type {
  MemberRecord,
  PublicProfileResult,
  Workspace,
  WorkspaceInvitation,
  WorkspacePrivacySettings,
  WorkspaceRole,
} from "@/types";
import { ApiError, apiClient, isApiEnabled, publicApiClient, unwrapData, withFallback } from "./client";
import { normalizePublicEntityProfile } from "./public-profile";
import { addSessionWorkspace, getSessionWorkspace, getSessionWorkspaces } from "@/lib/session-workspaces";
import { authenticatedBuilderFetch } from "./authenticated-fetch";

type UnknownRecord = Record<string, unknown>;

const record = (value: unknown): UnknownRecord =>
  value && typeof value === "object" ? value as UnknownRecord : {};

const stringValue = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;

const numberValue = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

function normalizeWorkspaceInvite(
  value: unknown,
  type: "email_invite" | "link_invite",
): MemberRecord | null {
  const raw = record(value);
  const id = stringValue(raw._id) || stringValue(raw.id);
  if (!id) return null;
  const role: WorkspaceRole =
    raw.role === "admin" || raw.role === "viewer" ? raw.role : "editor";
  return {
    id,
    type,
    name: type === "link_invite" ? "Active shareable link" : "Pending email invite",
    email: stringValue(raw.email) || "",
    role,
    projects: 0,
    joinedAt: stringValue(raw.createdAt),
  };
}

function normalizeWorkspace(value: unknown): Workspace | null {
  const raw = record(value);
  const id = stringValue(raw.id) || stringValue(raw._id);
  if (!id) return null;
  const used = numberValue(raw.creditsConsumed, numberValue(raw.creditsUsed));
  const remaining = numberValue(raw.creditsBalance);
  const role =
    raw.role === "admin" || raw.role === "editor" || raw.role === "viewer"
      ? raw.role
      : "owner";
  return {
    id,
    name: stringValue(raw.name) || "Workspace",
    handle: stringValue(raw.handle) || "",
    avatar: stringValue(raw.avatar),
    role,
    memberCount: numberValue(raw.members, numberValue(raw.memberCount)),
    visibility: raw.profileVisibility === "private" ? "private" : "public",
    credits: { used, remaining, total: used + remaining },
    creditLimit: typeof raw.creditLimit === "number" ? raw.creditLimit : null,
    allowPublicPreviewLinks: raw.allowPublicPreviewLinks !== false,
    publishAccessLevel:
      raw.publishAccessLevel === "owner" || raw.publishAccessLevel === "editor"
        ? raw.publishAccessLevel
        : "admin",
    isMember: raw.isMember !== false,
  };
}

/** All workspaces the user belongs to (docs: WorkspaceSwitcher / /api/workspaces). */
export function listWorkspaces(): Promise<Workspace[]> {
  if (!isApiEnabled()) return Promise.resolve(getSessionWorkspaces());
  return withFallback(
    () =>
      apiClient.get<unknown>("/api/workspaces").then((response) => {
        const wrapped = response as { data?: unknown };
        const source = Array.isArray(wrapped.data)
          ? wrapped.data
          : Array.isArray(response)
            ? response
            : [];
        return source.flatMap((value) => normalizeWorkspace(value) ?? []);
      }),
    [],
  );
}

export function getWorkspace(id: string): Promise<Workspace | null> {
  if (!isApiEnabled()) return Promise.resolve(getSessionWorkspace(id));
  return withFallback(
    () =>
      apiClient.get<unknown>(`/api/workspaces/${id}`).then((response) =>
        normalizeWorkspace(unwrapData(response))),
    null,
  );
}

export function checkHandleAvailable(handle: string): Promise<{ available: boolean }> {
  return withFallback(
    () => apiClient.get<{ available: boolean }>(`/api/workspaces/check-handle?handle=${encodeURIComponent(handle)}`),
    { available: false },
  );
}

export function createWorkspace(name: string): Promise<Workspace | null> {
  if (!isApiEnabled()) return Promise.resolve(addSessionWorkspace(name));
  return withFallback(
    () =>
      apiClient.post<unknown>("/api/workspaces", { name }).then((response) =>
        normalizeWorkspace(unwrapData(response))),
    null,
  );
}

export async function listMembers(workspaceId?: string): Promise<MemberRecord[]> {
  if (!workspaceId) return Promise.resolve([]);
  if (!isApiEnabled()) return [];

  const [membersResponse, collaboratorsResponse, invitesResponse, projectInvitesResponse] = await Promise.all([
    apiClient.get<unknown>(`/api/workspaces/${workspaceId}/members`).catch(() => null),
    apiClient.get<unknown>(`/api/workspaces/${workspaceId}/collaborators`).catch(() => null),
    apiClient.get<unknown>(`/api/workspaces/${workspaceId}/invites`).catch(() => null),
    apiClient.get<unknown>(`/api/workspaces/${workspaceId}/project-invites`).catch(() => null),
  ]);

  const members = unwrapData<unknown[]>(membersResponse);
  const collaborators = unwrapData<unknown[]>(collaboratorsResponse);
  const inviteGroups = record(unwrapData<unknown>(invitesResponse));
  const projectInvites = unwrapData<unknown[]>(projectInvitesResponse);
  const records: MemberRecord[] = [];

  if (Array.isArray(members)) {
    for (const value of members) {
      const raw = record(value);
      const profile = record(raw.profile);
      const id = stringValue(raw.userId);
      if (!id) continue;
      records.push({
        id,
        type: "member",
        name: stringValue(profile.name) || "Unknown member",
        email: stringValue(profile.email) || "",
        role:
          raw.role === "owner" || raw.role === "admin" || raw.role === "viewer"
            ? raw.role
            : "editor",
        projects: numberValue(raw.projectCount),
        joinedAt: stringValue(raw.joinedAt) || stringValue(raw.createdAt),
        creditLimit: typeof raw.creditLimit === "number" ? raw.creditLimit : null,
        totalUsage: typeof raw.creditsConsumed === "number" ? raw.creditsConsumed : null,
      });
    }
  }

  if (Array.isArray(collaborators)) {
    for (const value of collaborators) {
      const raw = record(value);
      const id = stringValue(raw.userId);
      if (!id) continue;
      const projectIds = Array.isArray(raw.projectIds)
        ? raw.projectIds.filter((projectId): projectId is string => typeof projectId === "string")
        : [];
      const creditLimits = record(raw.creditLimits);
      const firstProjectId = projectIds[0] ?? null;
      records.push({
        id,
        type: "collaborator",
        name: stringValue(raw.name) || "Unknown collaborator",
        email: stringValue(raw.email) || "",
        role: raw.role === "viewer" ? "viewer" : "editor",
        projects: numberValue(raw.projectCount, projectIds.length),
        creditLimit:
          firstProjectId && typeof creditLimits[firstProjectId] === "number"
            ? creditLimits[firstProjectId] as number
            : null,
        projectId: firstProjectId,
        projectIds,
      });
    }
  }

  const appendInvites = (values: unknown, type: "email_invite" | "link_invite") => {
    if (!Array.isArray(values)) return;
    for (const value of values) {
      const invite = normalizeWorkspaceInvite(value, type);
      if (invite) records.push(invite);
    }
  };
  appendInvites(inviteGroups.emailInvites, "email_invite");
  appendInvites(inviteGroups.linkInvites, "link_invite");

  if (Array.isArray(projectInvites)) {
    for (const value of projectInvites) {
      const raw = record(value);
      const id = stringValue(raw._id) || stringValue(raw.id);
      const projectId = stringValue(raw.projectId);
      if (!id) continue;
      records.push({
        id,
        type: "project_invite",
        name: "Pending project invite",
        email: stringValue(raw.email) || "",
        role: raw.role === "viewer" ? "viewer" : "editor",
        projects: 1,
        joinedAt: stringValue(raw.createdAt),
        projectId,
        projectIds: projectId ? [projectId] : [],
        projectName: stringValue(raw.projectName),
      });
    }
  }

  return records;
}

export function getPrivacySettings(workspaceId: string): Promise<WorkspacePrivacySettings | null> {
  return withFallback(
    () =>
      apiClient.get<unknown>(`/api/workspaces/${workspaceId}`).then((response) => {
        const raw = record(unwrapData(response));
        return {
          projectAccess: raw.defaultProjectVisibility === "invited" ? "invited" : "workspace",
          allowInviteLinks: raw.allowInviteLinks !== false,
          allowPublicPreviewLinks: raw.allowPublicPreviewLinks !== false,
          publishAccess:
            raw.publishAccessLevel === "owner" || raw.publishAccessLevel === "admin"
              ? raw.publishAccessLevel
              : "editor",
          dataCollection: raw.allowDataCollection !== false,
        };
      }),
    null,
  );
}

export async function updateWorkspace(
  id: string,
  patch: { name?: string; handle?: string; sharedCreditLimit?: number | null },
): Promise<void> {
  if (!isApiEnabled()) return;
  const { sharedCreditLimit, ...rest } = patch;
  await apiClient.put(`/api/workspaces/${id}`, {
    ...rest,
    ...(sharedCreditLimit !== undefined ? { creditLimit: sharedCreditLimit } : {}),
  });
}

export async function updateWorkspaceVisibility(id: string, visibility: "public" | "private"): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.put(`/api/workspaces/${id}/profile`, { profileVisibility: visibility });
}

export async function uploadWorkspaceAvatar(id: string, file: File): Promise<string | null> {
  const form = new FormData();
  form.append("avatar", file);
  const response = await authenticatedBuilderFetch(`/api/workspaces/${id}/avatar`, {
    method: "POST",
    body: form,
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
    throw new ApiError(
      typeof payload?.error === "string" ? payload.error : "Workspace avatar upload failed.",
      response.status,
    );
  }
  const payload = (await response.json()) as { avatar?: unknown; avatarUrl?: unknown };
  return typeof payload.avatarUrl === "string"
    ? payload.avatarUrl
    : typeof payload.avatar === "string"
      ? payload.avatar
      : null;
}

export async function leaveWorkspace(id: string): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.post(`/api/workspaces/${id}/leave`);
}

export async function updatePrivacySetting(
  id: string,
  key: keyof WorkspacePrivacySettings,
  value: unknown,
): Promise<void> {
  if (!isApiEnabled()) return;
  const backendKey = {
    projectAccess: "defaultProjectVisibility",
    allowInviteLinks: "allowInviteLinks",
    allowPublicPreviewLinks: "allowPublicPreviewLinks",
    publishAccess: "publishAccessLevel",
    dataCollection: "allowDataCollection",
  }[key];
  await apiClient.patch(`/api/workspaces/${id}/settings/privacy`, { [backendKey]: value });
}

export async function changeMemberRole(id: string, memberId: string, role: WorkspaceRole): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.put(`/api/workspaces/${id}/members/${memberId}/role`, { role });
}

export async function setMemberCreditLimit(id: string, memberId: string, limit: number | null): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.put(`/api/workspaces/${id}/members/${memberId}/credit-limit`, { creditLimit: limit });
}

export async function removeMember(id: string, memberId: string): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.delete(`/api/workspaces/${id}/members/${memberId}`);
}

export async function revokeInvite(id: string, inviteId: string, type: "email" | "link"): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.delete(`/api/workspaces/${id}/invites/${inviteId}?type=${type}`);
}

export async function inviteMember(
  id: string,
  email: string,
  role: WorkspaceRole,
): Promise<MemberRecord | null> {
  if (!isApiEnabled()) return null;
  const response = await apiClient.post<unknown>(`/api/workspaces/${id}/invites`, { email, role });
  return normalizeWorkspaceInvite(unwrapData(response), "email_invite");
}

export function createInviteLink(
  id: string,
  role: WorkspaceRole,
): Promise<{ url: string; invite: MemberRecord } | null> {
  return withFallback(
    () =>
      apiClient.post<unknown>(`/api/workspaces/${id}/invite-links`, { role }).then((response) => {
        const raw = record(unwrapData(response));
        const token = stringValue(raw.token);
        const invite = normalizeWorkspaceInvite(raw, "link_invite");
        if (!token || !invite) return null;
        const origin = typeof window !== "undefined" ? window.location.origin : "";
        return { url: `${origin}/join?token=${encodeURIComponent(token)}`, invite };
      }),
    null,
  );
}

function normalizeReceivedInvitation(value: unknown): WorkspaceInvitation | null {
  const raw = record(value);
  const id = stringValue(raw.id) || stringValue(raw._id);
  const workspaceId = stringValue(raw.workspaceId);
  if (!id || !workspaceId) return null;

  return {
    id,
    workspaceId,
    workspaceName: stringValue(raw.workspaceName) || "Workspace",
    workspaceAvatar: stringValue(raw.workspaceAvatar),
    inviterName: stringValue(raw.inviterName) || "A workspace admin",
    role:
      raw.role === "admin" || raw.role === "viewer" ? raw.role : "editor",
    createdAt: stringValue(raw.createdAt) || new Date().toISOString(),
    expiresAt: stringValue(raw.expiresAt) || new Date().toISOString(),
  };
}

/** Pending workspace invitations addressed to the signed-in user's email. */
export async function listReceivedWorkspaceInvitations(): Promise<WorkspaceInvitation[]> {
  if (!isApiEnabled()) return [];
  const response = await apiClient.get<unknown>("/api/workspaces/invitations");
  const source = unwrapData<unknown[]>(response);
  if (!Array.isArray(source)) return [];
  return source.flatMap((value) => normalizeReceivedInvitation(value) ?? []);
}

export async function acceptWorkspaceInvitation(
  invitationId: string,
): Promise<{ workspaceId: string }> {
  const response = await apiClient.post<unknown>(
    `/api/workspaces/invitations/${encodeURIComponent(invitationId)}/accept`,
  );
  const raw = record(unwrapData(response));
  const workspaceId = stringValue(raw.workspaceId);
  if (!workspaceId) {
    throw new Error("The invitation response did not include a workspace.");
  }
  return { workspaceId };
}

export async function declineWorkspaceInvitation(invitationId: string): Promise<void> {
  await apiClient.delete(
    `/api/workspaces/invitations/${encodeURIComponent(invitationId)}`,
  );
}

export async function setProjectCollaboratorCreditLimit(
  projectId: string,
  userId: string,
  creditLimit: number | null,
): Promise<void> {
  await apiClient.put(`/api/projects/${projectId}/share/users/${userId}/credit-limit`, { creditLimit });
}

export async function removeProjectCollaborator(projectId: string, userId: string): Promise<void> {
  await apiClient.delete(`/api/projects/${projectId}/share/users/${userId}`);
}

export async function revokeProjectInvite(projectId: string, inviteId: string): Promise<void> {
  await apiClient.delete(`/api/projects/${projectId}/share/invites/${inviteId}`);
}

/**
 * Public workspace by handle (docs/pages/web-app/workspace-public.md).
 * Resolves to not-found locally (no backend); distinguishes private (403).
 */
export async function getPublicWorkspace(handle: string): Promise<PublicProfileResult> {
  if (!isApiEnabled()) return { status: "not-found" };
  try {
    const response = await publicApiClient.get<unknown>(`/api/workspaces/@${encodeURIComponent(handle)}`);
    const profile = normalizePublicEntityProfile(response, "workspace", handle);
    return profile ? { status: "ok", profile } : { status: "not-found" };
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) return { status: "private" };
    return { status: "not-found" };
  }
}
