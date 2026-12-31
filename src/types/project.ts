/**
 * Projects and folders. Shape follows docs/pages/web-app/projects.md,
 * builder.md, project-settings.md and src/types/project.types.ts in the docs.
 */
export type ProjectStatus = "active" | "creating" | "restoring" | "archived" | "deleted";

export type ProjectVisibility =
  | "not_published"
  | "public"
  | "workspace"
  | "selected_members";

export interface ProjectCreator {
  id: string;
  name: string;
  avatar?: string | null;
  username?: string | null;
}

export type ProjectAccessRole = "owner" | "admin" | "editor" | "viewer" | "none";

export interface ProjectSharedUser {
  userId: string;
  role: "editor" | "viewer";
  creditLimit?: number | null;
}

export interface Project {
  id: string;
  /** The AI/build project id used for screenshots, preview and files. */
  aiProjectId?: string | null;
  /** Latest Builder session included by the real Web-App project endpoint. */
  sessionId?: string | null;
  name: string;
  description?: string | null;
  status: ProjectStatus;
  visibility: ProjectVisibility;
  /** Access mode used by the backend; separate from publication visibility. */
  accessMode?: "workspace" | "invited";
  workspaceId?: string | null;
  userId?: string | null;
  creatorId?: string | null;
  sharedWith?: ProjectSharedUser[];
  creator?: ProjectCreator | null;
  folderId?: string | null;
  screenshotUrl?: string | null;
  hasSuccessfulBuild?: boolean;
  isPublished?: boolean;
  publishedUrl?: string | null;
  publishedSubdomain?: string | null;
  publishVisibility?: "public" | "workspace" | "selected";
  publishAllowedMembers?: string[];
  customDomain?: string | null;
  customDomainStatus?: "pending" | "active" | "failed" | "none";
  customDomainVerification?: Array<{ type: string; name: string; value: string }>;
  customDomainCnameTarget?: string | null;
  lastPublishedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  lastViewedAt?: string | null;
}

export interface Folder {
  id: string;
  name: string;
  projectCount: number;
  visibility?: "workspace" | "personal";
  isPersonal?: boolean;
}

export type ProjectViewMode = "grid" | "list";

export type ProjectSortField =
  | "updatedAt"
  | "createdAt"
  | "name"
  | "lastViewedAt";

export type SortOrder = "asc" | "desc";
export type ProjectPublishStatus = "published" | "private" | "public" | "unpublished";

export interface ProjectQuery {
  scope?: "shared" | "published";
  workspaceId?: string;
  folderId?: string | null;
  search?: string;
  status?: ProjectStatus;
  visibility?: ProjectVisibility | "all";
  publishStatus?: ProjectPublishStatus;
  projectIds?: string[];
  recent?: boolean;
  creatorId?: string | null;
  sortBy?: ProjectSortField;
  sortOrder?: SortOrder;
  limit?: number;
  offset?: number;
}

export interface Paginated<T> {
  items: T[];
  total: number;
}
