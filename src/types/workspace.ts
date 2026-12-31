/**
 * Workspace and membership. Shape follows docs/pages/web-app/workspace.md,
 * members.md, privacy-security.md and architecture/api-overview.md.
 */
export type WorkspaceRole = "owner" | "admin" | "editor" | "viewer";

export interface WorkspaceCredits {
  used: number;
  remaining: number;
  total: number;
}

export interface Workspace {
  id: string;
  name: string;
  handle: string;
  avatar?: string | null;
  role: WorkspaceRole;
  memberCount: number;
  visibility?: ProfileVisibilityLike;
  credits?: WorkspaceCredits | null;
  creditLimit?: number | null;
  allowPublicPreviewLinks?: boolean;
  publishAccessLevel?: "owner" | "admin" | "editor";
  isMember?: boolean;
}

/** A pending email invitation visible only to its intended recipient. */
export interface WorkspaceInvitation {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceAvatar?: string | null;
  inviterName: string;
  role: Exclude<WorkspaceRole, "owner">;
  createdAt: string;
  expiresAt: string;
}

/** Public/private visibility, shared with profiles. */
export type ProfileVisibilityLike = "public" | "private";

/** A row in the unified Members table (members / collaborators / invitations). */
export type MemberRecordType =
  | "member"
  | "collaborator"
  | "email_invite"
  | "link_invite"
  | "project_invite";

export interface MemberRecord {
  id: string;
  type: MemberRecordType;
  name: string;
  email: string;
  role: WorkspaceRole;
  projects: number;
  joinedAt?: string | null;
  creditLimit?: number | null;
  totalUsage?: number | null;
  thisMonth?: number | null;
  isCurrentUser?: boolean;
  projectId?: string | null;
  projectIds?: string[];
  projectName?: string | null;
}

/** Workspace-level privacy & security settings (docs/pages/web-app/privacy-security.md). */
export interface WorkspacePrivacySettings {
  projectAccess: "workspace" | "invited";
  allowInviteLinks: boolean;
  allowPublicPreviewLinks: boolean;
  publishAccess: "owner" | "admin" | "editor";
  dataCollection: boolean;
}
