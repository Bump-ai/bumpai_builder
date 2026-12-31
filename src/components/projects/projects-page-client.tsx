"use client";

import * as React from "react";
import { FolderOpen } from "lucide-react";
import type { Folder } from "@/types";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useProjects } from "@/hooks/use-projects";
import { ProjectsHeader } from "./projects-header";
import { ProjectsFilterBar } from "./projects-filter-bar";
import { SelectionToolbar } from "./selection-toolbar";
import { ProjectGrid } from "./project-grid";
import { CreateFolderModal, EditFolderModal } from "./folder-modals";
import { MoveToFolderModal } from "./move-to-folder-modal";

export function ProjectsPageClient() {
  const p = useProjects();
  const [desktopInteractions, setDesktopInteractions] = React.useState(false);
  const isSelectionMode = p.isSelectionMode;
  const exitSelectionMode = p.exitSelectionMode;

  const [createFolderOpen, setCreateFolderOpen] = React.useState(false);
  const [editFolder, setEditFolder] = React.useState<Folder | null>(null);
  const [deleteFolder, setDeleteFolder] = React.useState<Folder | null>(null);
  const [moveProjectId, setMoveProjectId] = React.useState<string | null>(null);
  const [deleteProjectId, setDeleteProjectId] = React.useState<string | null>(null);

  const activeFolder = p.activeFolder;
  const filtered = Boolean(p.activeFolderId) || p.hasProjectFilters;
  const deletingProject = p.projects.find((proj) => proj.id === deleteProjectId) ?? null;
  const folderNames = p.folders.map((f) => f.name);

  React.useEffect(() => {
    const query = window.matchMedia("(min-width: 640px)");
    const update = () => setDesktopInteractions(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  React.useEffect(() => {
    if (!desktopInteractions && isSelectionMode) exitSelectionMode();
  }, [desktopInteractions, exitSelectionMode, isSelectionMode]);

  return (
    <div className="mx-auto w-full max-w-[888px] px-4 pb-12 pt-5 sm:px-6">
      <div className="flex flex-col gap-5 sm:gap-6">
        <ProjectsHeader
          folder={activeFolder?.name}
          onOpenRoot={() => p.openFolder(null)}
          onNewFolder={() => setCreateFolderOpen(true)}
          onEditFolder={() => setEditFolder(activeFolder)}
          onDeleteFolder={() => setDeleteFolder(activeFolder)}
        />
        <ProjectsFilterBar state={p} />
        {p.scope && <div className="flex items-center gap-2 text-xs text-fg-muted">
          <span>{p.scope === "mine" ? "Created by me" : p.scope === "shared" ? "Shared with me" : "Published projects"}</span>
          <button type="button" onClick={() => p.setScope(null)} className="text-brand-text underline">Clear filter</button>
        </div>}

        {desktopInteractions && p.isSelectionMode && (
          <SelectionToolbar
            selectedCount={p.selectedCount}
            folders={p.folders}
            onBulkMove={p.bulkMove}
            onBulkDelete={p.bulkDelete}
            onCancel={p.exitSelectionMode}
          />
        )}

        {p.error ? (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-danger/40 bg-danger-soft/40 px-6 py-16 text-center">
            <FolderOpen className="size-6 text-danger-text" />
            <p className="text-base font-semibold text-fg">Error loading projects</p>
            <p className="text-sm text-fg-muted">{p.error}</p>
            <Button type="button" variant="secondary" size="sm" onClick={() => void p.refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <ProjectGrid
            projects={p.projects}
            creators={p.creators}
            folders={p.folders}
            showFolders={!filtered}
            pinned={p.pinned}
            isLoading={p.isLoading}
            viewMode={p.viewMode}
            isSelectionMode={p.isSelectionMode}
            selectedIds={p.selectedIds}
            searchActive={filtered}
            desktopInteractions={desktopInteractions}
            onOpenProject={p.openProject}
            onToggleSelect={p.toggleSelect}
            onMoveProjectToFolder={p.moveProject}
            onRequestMove={setMoveProjectId}
            onDeleteProject={setDeleteProjectId}
            onOpenFolder={p.openFolder}
            onEditFolder={setEditFolder}
            onDeleteFolder={setDeleteFolder}
            onRenameFolder={p.renameFolder}
            onTogglePin={p.togglePin}
          />
        )}

        {p.total > p.pageSize && (
          <div className="flex items-center justify-between gap-2 border-t border-line pt-3 text-xs text-fg-muted">
            <span>{p.offset + 1}–{p.offset + p.projects.length} of {p.total} projects</span>
            <div className="flex gap-1.5">
              <Button variant="secondary" size="sm" disabled={p.isLoading || p.offset === 0} onClick={() => p.setOffset(p.offset - p.pageSize)}>Previous</Button>
              <Button variant="secondary" size="sm" disabled={p.isLoading || p.offset + p.pageSize >= p.total} onClick={() => p.setOffset(p.offset + p.pageSize)}>Next</Button>
            </div>
          </div>
        )}
      </div>

      {/* Modals */}
      <CreateFolderModal
        open={createFolderOpen}
        onOpenChange={setCreateFolderOpen}
        existingNames={folderNames}
        onCreate={p.createFolder}
      />
      <EditFolderModal
        open={editFolder !== null}
        onOpenChange={(v) => !v && setEditFolder(null)}
        folder={editFolder}
        existingNames={folderNames.filter((n) => n !== editFolder?.name)}
        onSave={async (name, visibility) => {
          if (!editFolder) throw new Error("No folder is selected.");
          await p.editFolder(editFolder.id, name, visibility);
        }}
      />
      <MoveToFolderModal
        open={moveProjectId !== null}
        onOpenChange={(v) => !v && setMoveProjectId(null)}
        folders={p.folders}
        onMove={async (folderId) => {
          if (!moveProjectId) throw new Error("No project is selected.");
          await p.moveProject(moveProjectId, folderId);
        }}
      />

      <ConfirmDialog
        open={deleteProjectId !== null}
        onOpenChange={(v) => !v && setDeleteProjectId(null)}
        title={deletingProject ? `Delete “${deletingProject.name}”?` : "Delete app?"}
        description="This permanently removes the app and its history. This action cannot be undone."
        confirmText="Delete project"
        icon="trash"
        onConfirm={async () => {
          if (!deleteProjectId) return;
          await p.deleteProject(deleteProjectId);
          setDeleteProjectId(null);
        }}
      />
      <ConfirmDialog
        open={deleteFolder !== null}
        onOpenChange={(v) => !v && setDeleteFolder(null)}
        title={deleteFolder ? `Delete “${deleteFolder.name}”?` : "Delete folder?"}
        description="The folder is removed. The apps inside it are moved back to the root, not deleted."
        confirmText="Delete folder"
        icon="trash"
        onConfirm={async () => {
          if (!deleteFolder) return;
          await p.deleteFolder(deleteFolder.id);
          setDeleteFolder(null);
        }}
      />
    </div>
  );
}
