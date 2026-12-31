"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useUser } from "@auth0/nextjs-auth0/client";
import type {
  Folder,
  Project,
  ProjectCreator,
  ProjectPublishStatus,
  ProjectSortField,
  ProjectVisibility,
  SortOrder,
} from "@/types";
import { useWorkspace } from "@/contexts/workspace-context";
import { toast } from "@/lib/toast";
import { PROJECTS_PAGE_SIZE } from "@/lib/config/project-filters";
import { useProjectPreferences } from "@/hooks/use-project-preferences";
import {
  createFolder as apiCreateFolder,
  createProject as apiCreateProject,
  deleteFolder as apiDeleteFolder,
  deleteProject as apiDeleteProject,
  listCreators,
  listFolders,
  listProjects,
  moveProjectToFolder as apiMoveProject,
  renameFolder as apiRenameFolder,
  updateFolderVisibility as apiUpdateFolderVisibility,
} from "@/lib/api/projects";

type Visibility = ProjectVisibility | "all";

/**
 * Assembles all Projects-page state (docs/pages/web-app/projects.md — the
 * useProjectsPage hook tree). Data comes from the data layer; folders are held
 * in session state so the folder workflow is exercisable before a backend is
 * connected, and every mutation still calls the documented endpoint.
 */
export function useProjects() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const activeFolderId = searchParams?.get("folder") ?? null;
  const requestedScope = searchParams?.get("scope");
  const scope = requestedScope === "shared" || requestedScope === "published" || requestedScope === "mine" ? requestedScope : null;
  const { user, isLoading: authLoading } = useUser();
  const userId = user?.sub;
  const {
    activeWorkspaceId,
    isLoading: isWorkspaceLoading,
    error: workspaceError,
    refresh: refreshWorkspaces,
  } = useWorkspace();

  const [projects, setProjects] = React.useState<Project[]>([]);
  const [total, setTotal] = React.useState(0);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [folders, setFolders] = React.useState<Folder[]>([]);
  const [creators, setCreators] = React.useState<ProjectCreator[]>([]);

  const [searchTerm, setSearchTerm] = React.useState("");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [sortBy, setSortBy] = React.useState<ProjectSortField>("updatedAt");
  const [sortOrder, setSortOrder] = React.useState<SortOrder>("desc");
  const [visibility, setVisibility] = React.useState<Visibility>("all");
  const [creatorId, setCreatorId] = React.useState<string | null>(null);
  const [viewMode, setViewModeState] = React.useState<"grid" | "list">("grid");
  const [publishStatus, setPublishStatus] = React.useState<ProjectPublishStatus | "all">("all");
  const [pinnedOnly, setPinnedOnly] = React.useState(false);
  const [recentOnly, setRecentOnly] = React.useState(false);
  const hasProjectFilters = Boolean(scope || searchQuery || creatorId || visibility !== "all" || publishStatus !== "all" || pinnedOnly || recentOnly);
  const queryFolderId = activeFolderId ?? (hasProjectFilters ? undefined : null);
  const { pinned, toggle: togglePreference } = useProjectPreferences();
  const pinnedIds = pinnedOnly ? pinned : undefined;
  const filterKey = JSON.stringify([activeWorkspaceId, activeFolderId, scope, searchQuery, sortBy, sortOrder, visibility, creatorId, publishStatus, pinnedOnly, recentOnly, pinnedIds]);
  const [pagination, setPagination] = React.useState({ key: "", offset: 0 });
  const offset = pagination.key === filterKey ? pagination.offset : 0;
  const setOffset = (next: number) => setPagination({ key: filterKey, offset: next });

  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(new Set());
  const [isSelectionMode, setIsSelectionMode] = React.useState(false);
  const projectRequestSequence = React.useRef(0);
  const metadataRequestSequence = React.useRef(0);

  const activeFolder = folders.find((f) => f.id === activeFolderId) ?? null;

  const fetchProjects = React.useCallback(async () => {
    const requestId = ++projectRequestSequence.current;
    if (isWorkspaceLoading || (scope === "mine" && authLoading)) return;
    if (!activeWorkspaceId || (scope === "mine" && !userId) || pinnedIds?.length === 0) {
      setProjects([]);
      setTotal(0);
      setError(workspaceError);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      const res = await listProjects({
        workspaceId: activeWorkspaceId,
        folderId: queryFolderId,
        scope: scope === "shared" || scope === "published" ? scope : undefined,
        search: searchQuery || undefined,
        status: "active",
        visibility,
        publishStatus: publishStatus === "all" ? undefined : publishStatus,
        projectIds: pinnedIds?.slice(0, 200),
        recent: recentOnly,
        creatorId: scope === "mine" ? userId : creatorId,
        sortBy,
        sortOrder,
        limit: PROJECTS_PAGE_SIZE,
        offset,
      });
      if (requestId !== projectRequestSequence.current) return;
      setProjects(res.items);
      setTotal(res.total);
    } catch {
      if (requestId !== projectRequestSequence.current) return;
      setError("We couldn't load your apps. Please try again.");
    } finally {
      if (requestId === projectRequestSequence.current) setIsLoading(false);
    }
  }, [activeWorkspaceId, queryFolderId, scope, authLoading, userId, searchQuery, visibility, creatorId, sortBy, sortOrder, publishStatus, pinnedIds, recentOnly, offset, isWorkspaceLoading, workspaceError]);

  React.useEffect(() => {
    void fetchProjects();
  }, [fetchProjects]);

  React.useEffect(() => {
    setSelectedIds(new Set());
    setIsSelectionMode(false);
  }, [filterKey, offset]);

  React.useEffect(() => {
    try { if (localStorage.getItem("bump:projects:view") === "list") setViewModeState("list"); } catch { /* Default to grid. */ }
  }, []);
  const setViewMode = (mode: "grid" | "list") => {
    setViewModeState(mode);
    try { localStorage.setItem("bump:projects:view", mode); } catch { /* Use session state. */ }
  };

  const loadFoldersAndCreators = React.useCallback(async () => {
    const requestId = ++metadataRequestSequence.current;
    if (isWorkspaceLoading) return;
    if (!activeWorkspaceId) {
      setFolders([]);
      setCreators([]);
      return;
    }
    const [nextFolders, nextCreators] = await Promise.all([
      listFolders(activeWorkspaceId),
      listCreators(activeWorkspaceId),
    ]);
    if (requestId !== metadataRequestSequence.current) return;
    setFolders(nextFolders);
    setCreators(nextCreators);
  }, [activeWorkspaceId, isWorkspaceLoading]);

  React.useEffect(() => {
    void loadFoldersAndCreators();
  }, [loadFoldersAndCreators]);

  // ── Search ────────────────────────────────────────────────────────────
  const submitSearch = React.useCallback(() => setSearchQuery(searchTerm.trim()), [searchTerm]);
  React.useEffect(() => {
    const timer = window.setTimeout(submitSearch, 200);
    return () => window.clearTimeout(timer);
  }, [submitSearch]);

  // ── Selection ─────────────────────────────────────────────────────────
  const enterSelectionMode = () => setIsSelectionMode(true);
  const exitSelectionMode = () => {
    setIsSelectionMode(false);
    setSelectedIds(new Set());
  };
  const toggleSelect = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // ── Folder CRUD (session state + documented endpoints) ────────────────
  const createFolder = async (name: string, folderVisibility: "workspace" | "personal") => {
    try {
      if (!activeWorkspaceId) throw new Error("Select a workspace before creating a folder.");
      const created = await apiCreateFolder(activeWorkspaceId, { name, visibility: folderVisibility });
      if (!created) throw new Error("The folder could not be created.");
      setFolders((prev) => [...prev, created]);
      window.dispatchEvent(new CustomEvent("folderCreated"));
      toast({ title: "Folder created", variant: "success" });
    } catch (error) {
      toast({
        title: "Couldn't create the folder",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
      throw error;
    }
  };

  const editFolder = async (id: string, name: string, folderVisibility: "workspace" | "personal") => {
    try {
      if (!activeWorkspaceId) throw new Error("Select a workspace before editing a folder.");
      await apiRenameFolder(activeWorkspaceId, id, name);
      await apiUpdateFolderVisibility(activeWorkspaceId, id, folderVisibility);
      setFolders((prev) =>
        prev.map((f) => (f.id === id ? { ...f, name, visibility: folderVisibility, isPersonal: folderVisibility === "personal" } : f)),
      );
      toast({ title: "Folder updated", variant: "success" });
    } catch (error) {
      toast({
        title: "Couldn't update the folder",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
      throw error;
    }
  };

  const renameFolder = async (id: string, name: string) => {
    if (!activeWorkspaceId) return;
    try {
      await apiRenameFolder(activeWorkspaceId, id, name);
      setFolders((prev) => prev.map((f) => (f.id === id ? { ...f, name } : f)));
    } catch (error) {
      toast({
        title: "Couldn't rename the folder",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
    }
  };

  const deleteFolder = async (id: string) => {
    try {
      if (!activeWorkspaceId) throw new Error("Select a workspace before deleting a folder.");
      await apiDeleteFolder(activeWorkspaceId, id);
      setFolders((prev) => prev.filter((f) => f.id !== id));
      if (id === activeFolderId) openFolder(null);
      toast({ title: "Folder deleted", variant: "destructive" });
    } catch (error) {
      toast({
        title: "Couldn't delete the folder",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
      throw error;
    }
  };

  // ── Project actions ───────────────────────────────────────────────────
  const moveProject = async (projectId: string, folderId: string | null) => {
    const movedProject = projects.find((project) => project.id === projectId);
    const sourceFolderId = movedProject?.folderId ?? activeFolderId;
    if (sourceFolderId === folderId) return;

    const previousProjects = projects;
    const previousFolders = folders;
    setProjects((current) =>
      folderId === activeFolderId
        ? current.map((project) =>
            project.id === projectId ? { ...project, folderId } : project,
          )
        : current.filter((project) => project.id !== projectId),
    );
    setFolders((current) =>
      current.map((folder) => {
        const leaving = folder.id === sourceFolderId;
        const entering = folder.id === folderId;
        if (leaving === entering) return folder;
        return {
          ...folder,
          projectCount: Math.max(0, folder.projectCount + (entering ? 1 : -1)),
        };
      }),
    );

    try {
      await apiMoveProject(projectId, folderId);
      toast({ title: folderId ? "Moved to folder" : "Moved to root", variant: "success" });
      await Promise.all([fetchProjects(), loadFoldersAndCreators()]);
    } catch (error) {
      setProjects(previousProjects);
      setFolders(previousFolders);
      toast({ title: "Couldn't move the app", variant: "destructive" });
      throw error;
    }
  };

  const deleteProject = async (projectId: string) => {
    const prev = projects;
    setProjects((p) => p.filter((proj) => proj.id !== projectId));
    try {
      await apiDeleteProject(projectId);
      window.dispatchEvent(new CustomEvent("projectDeleted", { detail: { id: projectId } }));
      toast({ title: "App deleted", variant: "destructive" });
      if (prev.length === 1 && offset > 0) setOffset(Math.max(0, offset - PROJECTS_PAGE_SIZE));
      else void fetchProjects();
    } catch (error) {
      setProjects(prev);
      toast({ title: "Couldn't delete the app", variant: "destructive" });
      throw error;
    }
  };

  const bulkMove = async (folderId: string | null) => {
    const ids = [...selectedIds];
    try {
      await Promise.all(ids.map((id) => apiMoveProject(id, folderId)));
      exitSelectionMode();
      toast({ title: `Moved ${ids.length} ${ids.length === 1 ? "app" : "apps"}`, variant: "success" });
      void fetchProjects();
    } catch (error) {
      toast({
        title: "Couldn't move the selected apps",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
      void fetchProjects();
    }
  };

  const bulkDelete = async () => {
    const ids = [...selectedIds];
    const previous = projects;
    setProjects((p) => p.filter((proj) => !selectedIds.has(proj.id)));
    try {
      await Promise.all(ids.map((id) => apiDeleteProject(id)));
      ids.forEach((id) => window.dispatchEvent(new CustomEvent("projectDeleted", { detail: { id } })));
      exitSelectionMode();
      toast({ title: `Deleted ${ids.length} ${ids.length === 1 ? "app" : "apps"}`, variant: "destructive" });
    } catch (error) {
      setProjects(previous);
      toast({
        title: "Couldn't delete the selected apps",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
      void fetchProjects();
    }
  };

  const createProject = async (name: string, description?: string): Promise<string | null> => {
    const project = await apiCreateProject({ name, description, workspaceId: activeWorkspaceId ?? undefined });
    return project?.id ?? null;
  };

  const updateLibraryUrl = (field: "folder" | "scope", value: string | null) => {
    const params = new URLSearchParams(searchParams?.toString());
    if (value) params.set(field, value);
    else params.delete(field);
    const query = params.toString();
    router.push(query ? `/projects?${query}` : "/projects");
  };
  const openFolder = (id: string | null) => updateLibraryUrl("folder", id);
  const openProject = (id: string) => router.push(`/projects/${id}/builder`);
  const refetch = React.useCallback(async () => {
    if (workspaceError || !activeWorkspaceId) {
      await refreshWorkspaces();
      return;
    }
    await fetchProjects();
  }, [activeWorkspaceId, fetchProjects, refreshWorkspaces, workspaceError]);

  return {
    // data
    projects,
    total,
    isLoading,
    error,
    folders,
    creators,
    activeFolder,
    activeFolderId,
    hasProjectFilters,
    scope,
    setScope: (value: typeof scope) => updateLibraryUrl("scope", value),
    offset,
    setOffset,
    pageSize: PROJECTS_PAGE_SIZE,
    // filters
    searchTerm,
    setSearchTerm,
    submitSearch,
    searchQuery,
    sortBy,
    sortOrder,
    setSort: (field: ProjectSortField, order: SortOrder) => {
      setSortBy(field);
      setSortOrder(order);
    },
    visibility,
    setVisibility,
    publishStatus,
    setPublishStatus,
    pinnedOnly,
    setPinnedOnly,
    recentOnly,
    setRecentOnly,
    pinned,
    togglePin: (id: string) => togglePreference(id, "pinned"),
    creatorId,
    setCreatorId,
    clearCreator: () => setCreatorId(null),
    viewMode,
    setViewMode,
    // selection
    isSelectionMode,
    selectedIds,
    selectedCount: selectedIds.size,
    enterSelectionMode,
    exitSelectionMode,
    toggleSelect,
    // folder CRUD
    createFolder,
    editFolder,
    renameFolder,
    deleteFolder,
    // project actions
    moveProject,
    deleteProject,
    bulkMove,
    bulkDelete,
    createProject,
    // nav
    openFolder,
    openProject,
    refetch,
  };
}

export type UseProjects = ReturnType<typeof useProjects>;
