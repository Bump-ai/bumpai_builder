"use client";

import * as React from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  KeyboardSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { FolderOpen } from "lucide-react";
import type { Folder, Project, ProjectCreator } from "@/types";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { FolderList } from "./folder-list";
import { ProjectCard, ProjectCardVisual } from "./project-card";
import { ProjectListView } from "./project-list-view";

interface ProjectGridProps {
  projects: Project[];
  creators: ProjectCreator[];
  folders: Folder[];
  showFolders: boolean;
  pinned: string[];
  isLoading: boolean;
  viewMode: "grid" | "list";
  isSelectionMode: boolean;
  selectedIds: Set<string>;
  searchActive: boolean;
  desktopInteractions: boolean;
  onOpenProject: (id: string) => void;
  onToggleSelect: (id: string) => void;
  onMoveProjectToFolder: (id: string, folderId: string | null) => void;
  onRequestMove: (id: string) => void;
  onDeleteProject: (id: string) => void;
  onOpenFolder: (id: string) => void;
  onEditFolder: (folder: Folder) => void;
  onDeleteFolder: (folder: Folder) => void;
  onRenameFolder: (id: string, name: string) => void;
  onTogglePin: (id: string) => void;
}

export function ProjectGrid(props: ProjectGridProps) {
  const {
    projects,
    creators,
    folders,
    showFolders,
    pinned,
    isLoading,
    viewMode,
    isSelectionMode,
    selectedIds,
    searchActive,
    desktopInteractions,
    onOpenProject,
    onToggleSelect,
    onMoveProjectToFolder,
    onRequestMove,
    onDeleteProject,
    onOpenFolder,
    onEditFolder,
    onDeleteFolder,
    onRenameFolder,
    onTogglePin,
  } = props;

  const [activeId, setActiveId] = React.useState<string | null>(null);
  const lastOverId = React.useRef<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor),
  );

  const projectsWithCreators = React.useMemo(() => {
    const creatorsById = new Map(creators.map((creator) => [creator.id, creator]));
    return projects.map((project) => {
      if (project.creator) return project;
      const creatorId = project.creatorId ?? project.userId;
      const creator = creatorId ? creatorsById.get(creatorId) : null;
      return creator ? { ...project, creator } : project;
    });
  }, [creators, projects]);

  const activeProject = projectsWithCreators.find((p) => p.id === activeId) ?? null;

  const onDragStart = (e: DragStartEvent) => {
    if (desktopInteractions) setActiveId(String(e.active.id));
  };
  const onDragOver = (e: DragOverEvent) => {
    if (e.over?.id) lastOverId.current = String(e.over.id);
  };
  const onDragEnd = (e: DragEndEvent) => {
    setActiveId(null);
    if (!desktopInteractions) return;
    const overId = e.over?.id ? String(e.over.id) : lastOverId.current;
    lastOverId.current = null;
    if (!overId) return;
    if (overId.startsWith("folder-")) {
      onMoveProjectToFolder(String(e.active.id), overId.replace("folder-", ""));
    } else if (overId === "project-grid") {
      onMoveProjectToFolder(String(e.active.id), null);
    }
  };
  const onDragCancel = () => {
    setActiveId(null);
    lastOverId.current = null;
  };

  return (
    <div className="flex flex-col gap-8">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        <DroppableProjectsArea enabled={desktopInteractions}>
          {showFolders && folders.length > 0 && <FolderList
            folders={folders}
            dragEnabled={desktopInteractions}
            onOpenFolder={onOpenFolder}
            onEditFolder={onEditFolder}
            onDeleteFolder={onDeleteFolder}
            onRenameFolder={onRenameFolder}
          />}

          {isLoading && projects.length === 0 ? (
            viewMode === "grid" ? (
              <GridSkeleton />
            ) : (
              <ListSkeleton />
            )
          ) : projects.length === 0 && showFolders && folders.length > 0 ? null : projects.length === 0 ? (
            <EmptyState
              icon={<FolderOpen />}
              title={searchActive ? "No projects found" : "No projects yet"}
              description={
                searchActive
                  ? "Try adjusting your search terms or filters."
                  : "Start building your first application with Bump AI."
              }
            />
          ) : viewMode === "grid" ? (
            <div className="grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
              {projectsWithCreators.map((project) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  draggable={desktopInteractions}
                  selectable={desktopInteractions && isSelectionMode}
                  selected={selectedIds.has(project.id)}
                  pinned={pinned.includes(project.id)}
                  onTogglePin={() => onTogglePin(project.id)}
                  onOpen={() => onOpenProject(project.id)}
                  onToggleSelect={() => onToggleSelect(project.id)}
                  onMove={() => onRequestMove(project.id)}
                  onRemove={() => onMoveProjectToFolder(project.id, null)}
                  onDelete={() => onDeleteProject(project.id)}
                />
              ))}
            </div>
          ) : (
            <ProjectListView
              projects={projectsWithCreators}
              folders={folders}
              pinned={pinned}
              onTogglePin={onTogglePin}
              draggable={desktopInteractions}
              selectable={desktopInteractions && isSelectionMode}
              selectedIds={selectedIds}
              onOpen={onOpenProject}
              onToggleSelect={onToggleSelect}
              onMove={onRequestMove}
              onRemove={(id) => onMoveProjectToFolder(id, null)}
              onDelete={onDeleteProject}
            />
          )}
        </DroppableProjectsArea>

        <DragOverlay dropAnimation={null}>
          {activeProject ? (
            <div className="cursor-grabbing">
              <ProjectCardVisual project={activeProject} dragging className="w-64" />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}

function DroppableProjectsArea({
  children,
  enabled,
}: {
  children: React.ReactNode;
  enabled: boolean;
}) {
  const { setNodeRef } = useDroppable({ id: "project-grid", disabled: !enabled });
  return (
    <div ref={setNodeRef} className="flex min-h-24 flex-col gap-8">
      {children}
    </div>
  );
}

function GridSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="flex flex-col overflow-hidden rounded-lg border border-line bg-surface-1">
          <Skeleton className="aspect-video w-full rounded-none" />
          <div className="flex flex-col gap-2 p-4">
            <Skeleton className="h-3.5 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-surface-1">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 border-b border-line p-4 last:border-0">
          <Skeleton className="size-9 rounded-md" />
          <Skeleton className="h-3.5 w-40" />
          <Skeleton className="ml-auto h-3 w-24" />
        </div>
      ))}
    </div>
  );
}
