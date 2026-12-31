import type { Folder, Paginated, Project, ProjectCreator, ProjectQuery, ProjectSettings } from "@/types";
import { ApiError, apiClient, isApiEnabled, unwrapData, withFallback } from "./client";
import {
  addSessionProject,
  getSessionProject,
  querySessionProjects,
  removeSessionProject,
  updateSessionProject,
} from "@/lib/session-projects";

type ProjectApiShape =
  | Project
  | { project?: unknown; data?: unknown; success?: boolean }
  | null
  | undefined;

const PROJECT_LIST_ATTEMPTS = 3;

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function isTransientProjectLoadError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status === 408 || error.status === 429 || error.status >= 500;
  }
  return error instanceof TypeError;
}

function normalizeProject(value: ProjectApiShape): Project | null {
  if (!value) return null;
  const wrapped = value as { project?: unknown; data?: unknown };
  const nested =
    wrapped.project && typeof wrapped.project === "object"
      ? wrapped.project
      : wrapped.data && typeof wrapped.data === "object"
        ? wrapped.data
        : value;
  const raw = nested as Record<string, unknown>;
  const id =
    (typeof raw.id === "string" && raw.id) ||
    (typeof raw._id === "string" && raw._id) ||
    null;
  if (!id) return null;
  const sharedWith = Array.isArray(raw.sharedWith)
    ? raw.sharedWith.flatMap((value) => {
        if (!value || typeof value !== "object") return [];
        const shared = value as Record<string, unknown>;
        if (typeof shared.userId !== "string") return [];
        return [{
          userId: shared.userId,
          role: shared.role === "viewer" ? "viewer" as const : "editor" as const,
          creditLimit: typeof shared.creditLimit === "number" ? shared.creditLimit : null,
        }];
      })
    : [];
  const publishedUrl =
    typeof raw.publishedUrl === "string" && raw.publishedUrl.length > 0
      ? raw.publishedUrl
      : null;
  const screenshotBaseUrl =
    typeof raw.screenshotUrl === "string"
      ? raw.screenshotUrl
      : typeof raw.aiProjectId === "string" && raw.hasScreenshot === true
        ? `/api/projects/${raw.aiProjectId}/screenshot`
        : null;
  const screenshotUrl = screenshotBaseUrl && typeof raw.updatedAt === "string"
    ? `${screenshotBaseUrl}${screenshotBaseUrl.includes("?") ? "&" : "?"}v=${encodeURIComponent(raw.updatedAt)}`
    : screenshotBaseUrl;
  return {
    ...(raw as unknown as Project),
    id,
    aiProjectId: typeof raw.aiProjectId === "string" ? raw.aiProjectId : null,
    sessionId: typeof raw.sessionId === "string" ? raw.sessionId : null,
    name: typeof raw.name === "string" ? raw.name : "Untitled project",
    description: typeof raw.description === "string" ? raw.description : null,
    status:
      raw.status === "creating" ||
      raw.status === "restoring" ||
      raw.status === "archived" ||
      raw.status === "deleted"
        ? raw.status
        : "active",
    visibility: !publishedUrl
      ? "not_published"
      : raw.publishVisibility === "workspace"
        ? "workspace"
        : raw.publishVisibility === "selected" || raw.publishVisibility === "selected_members"
          ? "selected_members"
        : "public",
    accessMode: raw.visibility === "invited" ? "invited" : "workspace",
    workspaceId:
      typeof raw.workspaceId === "string"
        ? raw.workspaceId
        : raw.workspaceId && typeof raw.workspaceId === "object" && "_id" in raw.workspaceId
          ? String((raw.workspaceId as { _id: unknown })._id)
          : null,
    userId: typeof raw.userId === "string" ? raw.userId : null,
    creatorId: typeof raw.creatorId === "string" ? raw.creatorId : null,
    sharedWith,
    folderId: typeof raw.folderId === "string" ? raw.folderId : null,
    screenshotUrl,
    hasSuccessfulBuild: raw.hasSuccessfulBuild === true,
    isPublished: publishedUrl !== null,
    publishedUrl,
    publishedSubdomain:
      publishedUrl && typeof raw.publishedSubdomain === "string"
        ? raw.publishedSubdomain
        : null,
    publishVisibility:
      raw.publishVisibility === "workspace" || raw.publishVisibility === "selected"
        ? raw.publishVisibility
        : "public",
    publishAllowedMembers: Array.isArray(raw.publishAllowedMembers)
      ? raw.publishAllowedMembers.filter((member): member is string => typeof member === "string")
      : [],
    customDomain: typeof raw.customDomain === "string" ? raw.customDomain : null,
    customDomainStatus:
      raw.customDomainStatus === "pending" ||
      raw.customDomainStatus === "active" ||
      raw.customDomainStatus === "failed"
        ? raw.customDomainStatus
        : "none",
    customDomainVerification: Array.isArray(raw.customDomainVerification)
      ? raw.customDomainVerification.flatMap((record) => {
          if (!record || typeof record !== "object") return [];
          const verification = record as Record<string, unknown>;
          if (
            typeof verification.type !== "string" ||
            typeof verification.name !== "string" ||
            typeof verification.value !== "string"
          ) {
            return [];
          }
          return [{
            type: verification.type,
            name: verification.name,
            value: verification.value,
          }];
        })
      : [],
    customDomainCnameTarget:
      typeof raw.customDomainCnameTarget === "string" ? raw.customDomainCnameTarget : null,
    lastPublishedAt: typeof raw.lastPublishedAt === "string" ? raw.lastPublishedAt : null,
  };
}

function normalizeFolder(value: unknown): Folder | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id =
    (typeof raw.id === "string" && raw.id) ||
    (typeof raw._id === "string" && raw._id);
  if (!id) return null;
  return {
    id,
    name: typeof raw.name === "string" ? raw.name : "Untitled folder",
    projectCount: typeof raw.projectCount === "number" ? raw.projectCount : 0,
    visibility: raw.visibility === "personal" ? "personal" : "workspace",
    isPersonal: raw.visibility === "personal",
  };
}

function toQueryString(query: ProjectQuery): string {
  const params = new URLSearchParams();
  if (query.scope) params.set("scope", query.scope);
  if (query.workspaceId) params.set("workspaceId", query.workspaceId);
  if (query.folderId !== undefined) params.set("folderId", query.folderId ?? "null");
  if (query.search) params.set("search", query.search);
  if (query.status) params.set("status", query.status);
  if (query.visibility && query.visibility !== "all") {
    params.set(
      "publishVisibility",
      query.visibility === "not_published" ? "not-published" : query.visibility === "selected_members" ? "selected" : query.visibility,
    );
  }
  if (query.creatorId) params.set("creatorId", query.creatorId);
  if (query.publishStatus) params.set("publishStatus", query.publishStatus);
  if (query.projectIds?.length) params.set("projectIds", query.projectIds.join(","));
  if (query.recent) params.set("recent", "true");
  if (query.sortBy) params.set("sortBy", query.sortBy === "lastViewedAt" ? "lastAccessedAt" : query.sortBy);
  if (query.sortOrder) params.set("sortOrder", query.sortOrder);
  params.set("limit", String(query.limit ?? 12));
  params.set("offset", String(query.offset ?? 0));
  return params.toString();
}

export function listProjects(query: ProjectQuery = {}): Promise<Paginated<Project>> {
  if (!isApiEnabled()) return Promise.resolve(querySessionProjects(query));
  return withFallback(
    async () => {
      let lastError: unknown;
      for (let attempt = 0; attempt < PROJECT_LIST_ATTEMPTS; attempt += 1) {
        try {
          const response = await apiClient.get<unknown>(`/api/projects?${toQueryString(query)}`);
          const raw = response as {
            items?: unknown[];
            data?: unknown[];
            total?: number;
            pagination?: { total?: number };
          };
          const source = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.data) ? raw.data : [];
          const items = source.flatMap((project) => {
            const normalized = normalizeProject(project as ProjectApiShape);
            return normalized ? [normalized] : [];
          });
          return {
            items,
            total: raw.total ?? raw.pagination?.total ?? items.length,
          };
        } catch (error) {
          lastError = error;
          if (
            attempt >= PROJECT_LIST_ATTEMPTS - 1 ||
            !isTransientProjectLoadError(error)
          ) {
            throw error;
          }
          await wait(200 * (attempt + 1));
        }
      }
      throw lastError;
    },
    { items: [], total: 0 },
  );
}

export function listRecentProjects(workspaceId?: string, limit = 3): Promise<Project[]> {
  return listProjects({ workspaceId, status: "active", sortBy: "updatedAt", sortOrder: "desc", limit }).then(
    (r) => r.items,
  );
}

export function listFolders(workspaceId?: string): Promise<Folder[]> {
  if (!workspaceId) return Promise.resolve([]);
  return withFallback(
    () =>
      apiClient.get<unknown>(`/api/workspaces/${workspaceId}/folders`).then((response) => {
        const source = unwrapData<unknown[]>(response);
        return Array.isArray(source) ? source.flatMap((value) => normalizeFolder(value) ?? []) : [];
      }),
    [],
  );
}

export function listCreators(workspaceId?: string): Promise<ProjectCreator[]> {
  if (!workspaceId) return Promise.resolve([]);
  return withFallback(
    () =>
      apiClient.get<unknown>(`/api/workspaces/${workspaceId}/creators`).then((response) => {
        const source = unwrapData<unknown[]>(response);
        if (!Array.isArray(source)) return [];
        return source.flatMap((value) => {
          if (!value || typeof value !== "object") return [];
          const raw = value as Record<string, unknown>;
          const id =
            (typeof raw.id === "string" && raw.id) ||
            (typeof raw.userId === "string" && raw.userId);
          if (!id) return [];
          return [{
            id,
            name: typeof raw.name === "string" ? raw.name : "Unknown creator",
            avatar: typeof raw.avatar === "string" ? raw.avatar : null,
            username: typeof raw.username === "string" ? raw.username : null,
          }];
        });
      }),
    [],
  );
}

export function createProject(input: {
  name: string;
  description?: string;
  workspaceId?: string;
  folderId?: string | null;
}): Promise<Project | null> {
  if (!isApiEnabled()) return Promise.resolve(addSessionProject(input));
  return withFallback(
    () => apiClient.post<ProjectApiShape>("/api/projects", input).then(normalizeProject),
    null,
  );
}

export async function deleteProject(projectId: string): Promise<void> {
  if (!isApiEnabled()) return removeSessionProject(projectId);
  await apiClient.delete(`/api/projects/${projectId}`);
}

export async function renameProject(projectId: string, name: string): Promise<void> {
  if (!isApiEnabled()) return updateSessionProject(projectId, { name });
  await apiClient.patch(`/api/projects/${projectId}`, { name });
}

export function getProject(projectId: string): Promise<Project | null> {
  if (!isApiEnabled()) return Promise.resolve(getSessionProject(projectId));
  return withFallback(
    () => apiClient.get<ProjectApiShape>(`/api/projects/${projectId}`).then(normalizeProject),
    null,
  );
}

export async function moveProjectToFolder(projectId: string, folderId: string | null): Promise<void> {
  if (!isApiEnabled()) return updateSessionProject(projectId, { folderId });
  await apiClient.patch(`/api/projects/${projectId}/folder`, { folderId });
}

/** Folder CRUD (docs/pages/web-app/projects.md — folder endpoints). */
export function createFolder(
  workspaceId: string,
  input: { name: string; visibility: "workspace" | "personal" },
): Promise<Folder | null> {
  return withFallback(
    () =>
      apiClient
        .post<unknown>(`/api/workspaces/${workspaceId}/folders`, input)
        .then((response) => normalizeFolder(unwrapData(response))),
    null,
  );
}

export async function renameFolder(workspaceId: string, folderId: string, name: string): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.put(`/api/workspaces/${workspaceId}/folders/${folderId}`, { name });
}

export async function updateFolderVisibility(
  workspaceId: string,
  folderId: string,
  visibility: "workspace" | "personal",
): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.patch(`/api/workspaces/${workspaceId}/folders/${folderId}/visibility`, { visibility });
}

export async function deleteFolder(workspaceId: string, folderId: string): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.delete(`/api/workspaces/${workspaceId}/folders/${folderId}`);
}

export function getProjectSettings(projectId: string): Promise<ProjectSettings | null> {
  return withFallback(
    () =>
      apiClient.get<unknown>(`/api/projects/${projectId}/settings`).then((response) => {
        const raw = unwrapData<Record<string, unknown>>(response);
        if (!raw) return null;
        const owner = raw.owner && typeof raw.owner === "object" ? raw.owner as Record<string, unknown> : {};
        const creator = raw.creator && typeof raw.creator === "object" ? raw.creator as Record<string, unknown> : {};
        return {
          id: typeof raw.id === "string" ? raw.id : projectId,
          name: typeof raw.name === "string" ? raw.name : "Untitled project",
          description: typeof raw.description === "string" ? raw.description : null,
          createdAt: typeof raw.createdAt === "string" ? raw.createdAt : null,
          updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
          ownerName: typeof owner.name === "string" ? owner.name : null,
          ownerEmail: typeof owner.email === "string" ? owner.email : null,
          createdByName: typeof creator.name === "string" ? creator.name : null,
          workspaceName: typeof raw.workspaceName === "string" ? raw.workspaceName : null,
          workspaceId: typeof raw.workspaceId === "string" ? raw.workspaceId : null,
          apiCost: typeof raw.apiCost === "number" ? raw.apiCost : null,
          creditsConsumed: typeof raw.creditsConsumed === "number" ? raw.creditsConsumed : null,
          isPublished: raw.isPublished === true,
          publishedUrl: typeof raw.publishedUrl === "string" ? raw.publishedUrl : null,
          isOwner: raw.isOwner !== false,
        } satisfies ProjectSettings;
      }),
    null,
  );
}

export async function unpublishProject(projectId: string): Promise<void> {
  if (!isApiEnabled()) return;
  await apiClient.post(`/api/projects/${projectId}/unpublish`);
}

export async function transferProjectToWorkspace(
  projectId: string,
  newWorkspaceId: string,
): Promise<void> {
  await apiClient.patch(`/api/projects/${projectId}/workspace`, { newWorkspaceId });
}

export async function transferProjectOwnership(
  projectId: string,
  newOwnerId: string,
): Promise<void> {
  await apiClient.patch(`/api/projects/${projectId}/owner`, { newOwnerId });
}
