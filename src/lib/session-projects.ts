import type { Project, ProjectQuery } from "@/types";

/**
 * Session-scoped project store used ONLY when no backend is connected. It holds
 * projects the USER creates via the documented "Create App" flow so the full
 * navigation (create → Builder → reopen from Dashboard/Projects) works locally.
 * Nothing is ever seeded — the store is empty until the user creates a project,
 * and it clears when the tab closes. With a backend connected this is bypassed.
 */
const KEY = "bump_session_projects";

function now() {
  return new Date().toISOString();
}

function read(): Project[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(window.sessionStorage.getItem(KEY) ?? "[]") as Project[];
  } catch {
    return [];
  }
}

function write(list: Project[]) {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(KEY, JSON.stringify(list));
}

export function addSessionProject(input: { name: string; description?: string; folderId?: string | null }): Project {
  const project: Project = {
    id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `p-${Date.now()}`,
    name: input.name,
    description: input.description ?? null,
    status: "active",
    visibility: "not_published",
    folderId: input.folderId ?? null,
    createdAt: now(),
    updatedAt: now(),
    lastViewedAt: now(),
  };
  write([project, ...read()]);
  return project;
}

export function getSessionProject(id: string): Project | null {
  return read().find((p) => p.id === id) ?? null;
}

export function updateSessionProject(id: string, patch: Partial<Project>): void {
  write(read().map((p) => (p.id === id ? { ...p, ...patch, updatedAt: now() } : p)));
}

export function removeSessionProject(id: string): void {
  write(read().filter((p) => p.id !== id));
}

/** Query the session store with the same filters as the real projects endpoint. */
export function querySessionProjects(query: ProjectQuery): { items: Project[]; total: number } {
  let items = read();
  if (query.workspaceId) items = items.filter(project => project.workspaceId === query.workspaceId);
  if (query.creatorId) items = items.filter(project => project.creatorId === query.creatorId || project.userId === query.creatorId);
  if (query.scope === "published") items = items.filter(project => project.isPublished || project.publishedUrl);
  if (query.scope === "shared") items = [];
  if (query.publishStatus) {
    items = items.filter(project => {
      const published = Boolean(project.isPublished || project.publishedUrl);
      if (query.publishStatus === "unpublished") return !published;
      if (!published) return false;
      const isPrivate = project.visibility === "workspace" || project.visibility === "selected_members";
      if (query.publishStatus === "private") return isPrivate;
      if (query.publishStatus === "public") return !isPrivate;
      return true;
    });
  }
  if (query.projectIds) items = items.filter(project => query.projectIds?.includes(project.id));
  if (query.recent) {
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    items = items.filter(project => project.lastViewedAt && Date.parse(project.lastViewedAt) >= cutoff);
  }
  if (query.folderId) items = items.filter((p) => p.folderId === query.folderId);
  else if (query.folderId === null) items = items.filter(project => !project.folderId);
  if (query.search) {
    const q = query.search.toLowerCase();
    items = items.filter((p) => p.name.toLowerCase().includes(q));
  }
  if (query.visibility && query.visibility !== "all") {
    items = items.filter((p) => p.visibility === query.visibility);
  }
  const sortBy = query.sortBy ?? "updatedAt";
  const dir = query.sortOrder === "asc" ? 1 : -1;
  items = [...items].sort((a, b) => {
    if (sortBy === "name") return a.name.localeCompare(b.name) * dir;
    const av = String(a[sortBy] ?? "");
    const bv = String(b[sortBy] ?? "");
    return av < bv ? dir : av > bv ? -dir : 0;
  });
  const total = items.length;
  const limit = query.limit ?? items.length;
  const offset = query.offset ?? 0;
  return { items: items.slice(offset, offset + limit), total };
}
