"use client";

import * as React from "react";
import { useDraggable } from "@dnd-kit/core";
import { FolderInput, FolderMinus, GripVertical, MoreVertical, Pin, Trash2 } from "lucide-react";
import type { Folder, Project } from "@/types";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ProjectThumbnail } from "./project-thumbnail";
import { editedLabel, relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useProfile } from "@/contexts/profile-context";
import { CreatorAvatarLink } from "./creator-avatar-link";

interface Props {
  projects: Project[];
  folders: Folder[];
  pinned: string[];
  onTogglePin: (id: string) => void;
  draggable: boolean;
  selectable: boolean;
  selectedIds: Set<string>;
  onOpen: (id: string) => void;
  onToggleSelect: (id: string) => void;
  onMove: (id: string) => void;
  onRemove: (id: string) => void;
  onDelete: (id: string) => void;
  dimmed?: boolean;
}

/** List view — a clean, scannable table (docs: ProjectListView). */
export function ProjectListView({
  projects,
  folders,
  pinned,
  onTogglePin,
  draggable,
  selectable,
  selectedIds,
  onOpen,
  onToggleSelect,
  onMove,
  onRemove,
  onDelete,
  dimmed,
}: Props) {
  const { profile } = useProfile();
  const folderNames = new Map(folders.map(folder => [folder.id, folder.name]));

  return (
    <div className={cn("overflow-hidden", dimmed && "pointer-events-none opacity-50")}>
      <div className="overflow-x-auto">
        <table className="w-full table-fixed border-collapse text-[13px]">
          <thead>
            <tr className="border-b border-line text-left text-xs font-medium text-fg-subtle">
              <th className="hidden w-8 sm:table-cell" />
              <th className="py-2 pl-2 font-medium lg:pl-[142px]">Name</th>
              <th className="hidden w-24 px-1 py-2 font-medium lg:table-cell">Created at</th>
              <th className="hidden w-28 px-1 py-2 font-medium sm:table-cell">Owner</th>
              <th className="hidden w-24 px-1 py-2 font-medium lg:table-cell">Folder</th>
              <th className="w-16 py-2"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {projects.map((project) => {
              const selected = selectedIds.has(project.id);
              const isPinned = pinned.includes(project.id);
              const creatorName = project.creator?.name?.trim() || profile?.name || null;
              const creatorAvatar = project.creator?.avatar ?? profile?.avatar ?? null;
              const creatorUsername = project.creator?.username ?? profile?.username ?? null;
              return (
                <DraggableProjectRow
                  key={project.id}
                  projectId={project.id}
                  disabled={selectable || !draggable}
                  onClick={() => (selectable ? onToggleSelect(project.id) : onOpen(project.id))}
                  selected={selected}
                  leadingCell={
                    selectable ? (
                      <Checkbox
                        checked={selected}
                        onCheckedChange={() => onToggleSelect(project.id)}
                        aria-label={`Select ${project.name}`}
                      />
                    ) : null
                  }
                >
                  <td className="min-w-0 px-1 py-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <ProjectThumbnail project={project} className="h-11 w-[72px] shrink-0 rounded-md border border-line lg:h-[60px] lg:w-[126px]" />
                      <button type="button" className="min-w-0 flex-1 rounded-md text-left focus-visible:outline-2 focus-visible:outline-brand"
                        onClick={event => {
                          if (event.detail !== 0) return;
                          event.stopPropagation();
                          if (selectable) onToggleSelect(project.id);
                          else onOpen(project.id);
                        }}>
                        <span className="block truncate font-semibold text-fg">{project.name}</span>
                        <span className="block truncate text-xs text-fg-muted">{project.updatedAt ? editedLabel(project.updatedAt) : "Not edited yet"}</span>
                      </button>
                    </div>
                  </td>
                  <td className="hidden whitespace-nowrap px-1 py-2 text-xs text-fg-muted lg:table-cell">
                    {project.createdAt ? relativeTime(project.createdAt) : "—"}
                  </td>
                  <td className="hidden px-1 py-2 sm:table-cell">
                    <div className="flex min-w-0 items-center gap-2">
                      <CreatorAvatarLink
                        name={creatorName}
                        avatar={creatorAvatar}
                        username={creatorUsername}
                        className="[&>*]:size-6"
                      />
                      {creatorName && <span className="truncate text-fg-muted">{creatorName}</span>}
                    </div>
                  </td>
                  <td className="hidden truncate px-1 py-2 text-xs text-fg-muted lg:table-cell">
                    {project.folderId ? folderNames.get(project.folderId) ?? "—" : "—"}
                  </td>
                  <td
                    data-no-project-drag
                    className="py-2"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {!selectable && (
                      <div className="flex items-center">
                        <button type="button" aria-label={`${isPinned ? "Unpin" : "Pin"} ${project.name}`} aria-pressed={isPinned}
                          onClick={() => onTogglePin(project.id)}
                          className="grid size-7 place-items-center rounded-md text-fg-muted hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-brand">
                          <Pin className={cn("size-3.5", isPinned && "fill-current text-brand-text")} />
                        </button>
                        <ProjectActions project={project} onMove={onMove} onRemove={onRemove} onDelete={onDelete} />
                      </div>
                    )}
                  </td>
                </DraggableProjectRow>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ProjectActions({
  project,
  onMove,
  onRemove,
  onDelete,
}: {
  project: Project;
  onMove: (id: string) => void;
  onRemove: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`${project.name} options`}
          className="grid size-8 place-items-center rounded-md text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <MoreVertical className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => onMove(project.id)}>
          <FolderInput />
          Move to folder
        </DropdownMenuItem>
        {project.folderId && (
          <DropdownMenuItem onSelect={() => onRemove(project.id)}>
            <FolderMinus />
            Remove from folder
          </DropdownMenuItem>
        )}
        <DropdownMenuItem destructive onSelect={() => onDelete(project.id)}>
          <Trash2 />
          Delete project
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DraggableProjectRow({
  projectId,
  disabled,
  selected,
  onClick,
  leadingCell,
  children,
}: {
  projectId: string;
  disabled: boolean;
  selected: boolean;
  onClick: () => void;
  leadingCell: React.ReactNode;
  children: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: projectId,
    disabled,
  });
  const style: React.CSSProperties = {
    transform: transform
      ? `translate3d(${transform.x}px, ${transform.y}px, 0)`
      : undefined,
    touchAction: "auto",
    userSelect: disabled ? "auto" : "none",
  };
  const suppressClick = React.useRef(false);

  React.useEffect(() => {
    if (isDragging) {
      suppressClick.current = true;
      return;
    }
    if (!suppressClick.current) return;
    const timer = window.setTimeout(() => {
      suppressClick.current = false;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [isDragging]);

  const handlePointerDown = (event: React.PointerEvent<HTMLTableRowElement>) => {
    const target = event.target as HTMLElement;
    if (
      disabled ||
      event.pointerType === "touch" ||
      target.closest("[data-no-project-drag]") ||
      target.closest("[data-project-drag-handle]")
    ) {
      return;
    }
    listeners?.onPointerDown?.(event);
  };

  return (
    <tr
      ref={setNodeRef}
      style={style}
      onPointerDown={handlePointerDown}
      onDragStart={(e) => e.preventDefault()}
      onClick={() => {
        if (!suppressClick.current) onClick();
      }}
      className={cn(
        "cursor-pointer rounded-lg transition-colors",
        selected ? "bg-surface-2" : "hover:bg-surface-2",
        isDragging && "opacity-40",
      )}
    >
      <td
        data-no-project-drag={disabled ? true : undefined}
        className="hidden w-8 py-2 sm:table-cell"
        onClick={(e) => e.stopPropagation()}
      >
        {disabled ? (
          leadingCell
        ) : (
          <button
            type="button"
            data-project-drag-handle
            {...attributes}
            {...listeners}
            aria-label="Drag project"
            className="grid size-6 cursor-grab touch-none place-items-center rounded-md text-fg-subtle hover:bg-surface-3 hover:text-fg active:cursor-grabbing"
          >
            <GripVertical className="size-4" />
          </button>
        )}
      </td>
      {children}
    </tr>
  );
}
