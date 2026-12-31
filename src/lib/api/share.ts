import type { WorkspaceRole } from "@/types";
import { apiClient, isApiEnabled, unwrapData, withFallback } from "./client";

/** Collaborator sharing (docs/pages/web-app/deploy.md — header/share). */
export interface ShareUser {
  id: string;
  name: string;
  email: string;
  role: WorkspaceRole;
}
export interface ShareEmailInvite {
  id: string;
  email: string;
  role: WorkspaceRole;
}
export interface SharePreviewToken {
  id: string;
  expiresAt: string | null;
  name?: string;
  url?: string;
  allowComments?: boolean;
}
export interface ShareAccess {
  canAssignViewer?: boolean;
  owner: ShareUser | null;
  collaborators: ShareUser[];
  emailInvites: ShareEmailInvite[];
  previewTokens: SharePreviewToken[];
}

const EMPTY: ShareAccess = { owner: null, collaborators: [], emailInvites: [], previewTokens: [] };

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? value as Record<string, unknown> : {};

const stringValue = (value: unknown): string =>
  typeof value === "string" ? value : "";

function roleValue(value: unknown): WorkspaceRole {
  if (value === "owner" || value === "admin" || value === "viewer") return value;
  return "editor";
}

export function getShareAccess(projectId: string): Promise<ShareAccess> {
  return withFallback(
    () =>
      apiClient.get<unknown>(`/api/projects/${projectId}/share/access`).then((response) => {
        const raw = record(unwrapData(response));
        const creator = record(raw.creator);
        const sharedUsers = Array.isArray(raw.sharedUsers) ? raw.sharedUsers : [];
        const emailInvites = Array.isArray(raw.emailInvites) ? raw.emailInvites : [];
        const previewTokens = Array.isArray(raw.previewTokens) ? raw.previewTokens : [];
        const ownerId = stringValue(creator.userId) || stringValue(creator.id);
        return {
          canAssignViewer: typeof raw.canAssignViewer === "boolean" ? raw.canAssignViewer : undefined,
          owner: ownerId
            ? {
                id: ownerId,
                name: stringValue(creator.name) || "Project owner",
                email: stringValue(creator.email),
                role: "owner",
              }
            : null,
          collaborators: sharedUsers.flatMap((value) => {
            const user = record(value);
            const id = stringValue(user.userId) || stringValue(user.id);
            return id
              ? [{
                  id,
                  name: stringValue(user.name) || id,
                  email: stringValue(user.email),
                  role: roleValue(user.role),
                }]
              : [];
          }),
          emailInvites: emailInvites.flatMap((value) => {
            const invite = record(value);
            const id = stringValue(invite._id) || stringValue(invite.id);
            return id
              ? [{
                  id,
                  email: stringValue(invite.email),
                  role: roleValue(invite.role),
                }]
              : [];
          }),
          previewTokens: previewTokens.flatMap((value) => {
            const token = record(value);
            const id = stringValue(token.tokenId) || stringValue(token._id) || stringValue(token.id);
            return id
              ? [{
                  id,
                  expiresAt: stringValue(token.expiresAt) || null,
                  name: stringValue(token.name),
                  url: stringValue(token.url),
                  allowComments: token.allowComments === true,
                }]
              : [];
          }),
        };
      }),
    EMPTY,
  );
}

export async function inviteByEmail(projectId: string, email: string, role: WorkspaceRole): Promise<boolean> {
  if (!isApiEnabled()) return false;
  await apiClient.post(`/api/projects/${projectId}/share/invite`, { email, role });
  return true;
}

export function generatePreviewLink(projectId: string, options?: { name: string; allowComments: boolean }): Promise<{ url: string } | null> {
  return withFallback(
    () =>
      apiClient.post<unknown>(`/api/projects/${projectId}/share/preview-token`, options).then((response) => {
        const data = record(unwrapData(response));
        const url = stringValue(data.previewUrl) || stringValue(data.url);
        return url ? { url } : null;
      }),
    null,
  );
}

export async function updatePreviewLink(projectId: string, tokenId: string, allowComments: boolean) {
  await apiClient.patch(`/api/projects/${projectId}/share/preview-tokens/${tokenId}`, { allowComments });
}

export function generateInviteLink(projectId: string, role: WorkspaceRole): Promise<{ url: string } | null> {
  return withFallback(
    () =>
      apiClient.post<unknown>(`/api/projects/${projectId}/share/invite-link`, { role }).then((response) => {
        const data = record(unwrapData(response));
        const url = stringValue(data.inviteUrl) || stringValue(data.url);
        return url ? { url } : null;
      }),
    null,
  );
}

export async function changeCollaboratorRole(projectId: string, userId: string, role: WorkspaceRole): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.put(`/api/projects/${projectId}/share/users/${userId}/role`, { role });
}

export async function removeCollaborator(projectId: string, userId: string): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.delete(`/api/projects/${projectId}/share/users/${userId}`);
}

export async function revokeShareInvite(projectId: string, inviteId: string, kind: "invites" | "preview-tokens"): Promise<void> {
  if (!isApiEnabled()) return;
  const suffix = kind === "invites" ? "?type=email" : "";
  await apiClient.delete(`/api/projects/${projectId}/share/${kind}/${inviteId}${suffix}`);
}
