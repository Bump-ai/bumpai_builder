"use client";

import * as React from "react";
import { useDraggable } from "@dnd-kit/core";
import { FolderInput, FolderMinus, GripVertical, MoreVertical, Pin, Trash2 } from "lucide-react";
import type { Project } from "@/types";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ProjectThumbnail } from "./project-thumbnail";
import { editedLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useProfile } from "@/contexts/profile-context";
import { CreatorAvatarLink } from "./creator-avatar-link";

interface ProjectCardProps {
  project: Project;
  draggable: boolean;
  selectable: boolean;
  selected: boolean;
  pinned: boolean;
  onTogglePin: () => void;
  onOpen: () => void;
  onToggleSelect: () => void;
  onMove: () => void;
  onRemove: () => void;
  onDelete: () => void;
}

/** Pure visual card (also used as the drag ghost). */
export function ProjectCardVisual({
  project,
  selected,
  dragging,
  interactiveCreator = false,
  className,
}: {
  project: Project;
  selected?: boolean;
  dragging?: boolean;
  interactiveCreator?: boolean;
  className?: string;
}) {
  const { profile } = useProfile();
  const ownerName = project.creator?.name ?? profile?.name ?? null;
  const ownerAvatar = project.creator?.avatar ?? profile?.avatar ?? null;
  const ownerUsername = project.creator?.username ?? profile?.username ?? null;

  return (
    <div
      className={cn(
        "flex flex-col rounded-xl",
        dragging && "bg-surface-1 shadow-overlay",
        className,
      )}
    >
      <div className={cn("relative overflow-hidden rounded-xl border border-line", selected && "border-brand ring-1 ring-brand")}>
        <ProjectThumbnail project={project} className="aspect-video w-full" />
        {project.isPublished && <span className="absolute bottom-2 left-2 rounded-sm bg-white px-1.5 py-0.5 text-[10px] font-medium text-zinc-900">Published</span>}
      </div>
      <div className="flex items-center gap-2 pt-2.5">
        <CreatorAvatarLink
          name={ownerName}
          avatar={ownerAvatar}
          username={ownerUsername}
          interactive={interactiveCreator}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-fg">{project.name}</div>
          <div className="truncate text-xs text-fg-subtle">
            {project.updatedAt ? editedLabel(project.updatedAt) : "Not edited yet"}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Interactive, draggable project card (docs: ProjectCard / DraggableProjectCard). */
export function ProjectCard({
  project,
  draggable,
  selectable,
  selected,
  pinned,
  onTogglePin,
  onOpen,
  onToggleSelect,
  onMove,
  onRemove,
  onDelete,
}: ProjectCardProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: project.id,
    disabled: selectable || !draggable,
  });
  const dragStyle: React.CSSProperties = {
    transform: transform
      ? `translate3d(${transform.x}px, ${transform.y}px, 0)`
      : undefined,
    touchAction: "auto",
    userSelect: selectable || !draggable ? "auto" : "none",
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

  const handleClick = () => {
    if (suppressClick.current) return;
    if (selectable) onToggleSelect();
    else onOpen();
  };

  const handleCardPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (
      selectable ||
      !draggable ||
      event.pointerType === "touch" ||
      target.closest("[data-no-project-drag]") ||
      target.closest("[data-project-drag-handle]")
    ) {
      return;
    }
    listeners?.onPointerDown?.(event);
  };

  return (
    <div
      ref={setNodeRef}
      style={dragStyle}
      onPointerDown={handleCardPointerDown}
      onDragStart={(e) => e.preventDefault()}
      onClick={handleClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handleClick();
        }
      }}
      className={cn(
        "group relative cursor-pointer rounded-lg outline-none transition-colors",
        "focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
        isDragging && "opacity-40",
      )}
    >
      <ProjectCardVisual
        project={project}
        selected={selected}
        interactiveCreator
      />

      {!selectable && draggable && (
        <button
          type="button"
          data-project-drag-handle
          {...attributes}
          {...listeners}
          onClick={(e) => e.stopPropagation()}
          aria-label={`Drag ${project.name}`}
          className="absolute left-3 top-3 z-10 hidden size-8 cursor-grab touch-none place-items-center rounded-md bg-canvas/80 text-fg-muted opacity-0 shadow-sm backdrop-blur-sm transition-[opacity,background-color,color] hover:bg-surface-3 hover:text-fg focus-visible:cursor-grabbing focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand active:cursor-grabbing group-hover:opacity-100 sm:grid"
        >
          <GripVertical className="size-4" />
        </button>
      )}

      {/* Selection checkbox — visible on hover, in selection mode, or when selected */}
      {(selectable || selected) && (
        <div
          data-no-project-drag
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect();
          }}
          className="absolute left-3 top-3 z-10"
        >
          <span className="grid place-items-center rounded-md bg-canvas/70 p-1 backdrop-blur-sm">
            <Checkbox checked={selected} aria-label={`Select ${project.name}`} />
          </span>
        </div>
      )}

      {/* Overflow menu */}
      {!selectable && (
        <div
          data-no-project-drag
          className="absolute right-2 top-2 flex gap-1"
        >
          <button type="button" aria-label={`${pinned ? "Unpin" : "Pin"} ${project.name}`} aria-pressed={pinned}
            onClick={event => { event.stopPropagation(); onTogglePin(); }}
            className={cn("grid size-7 place-items-center rounded-md bg-canvas/80 text-fg-muted transition-opacity hover:text-fg focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100", !pinned && "opacity-0")}>
            <Pin className={cn("size-3.5", pinned && "fill-current text-brand-text")} />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                aria-label={`${project.name} options`}
                className="grid size-7 place-items-center rounded-md bg-canvas/80 text-fg-muted opacity-0 transition-opacity hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand group-hover:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"
              >
                <MoreVertical className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
              <DropdownMenuItem onSelect={onMove}>
                <FolderInput />
                Move to folder
              </DropdownMenuItem>
              {project.folderId && (
                <DropdownMenuItem onSelect={onRemove}>
                  <FolderMinus />
                  Remove from folder
                </DropdownMenuItem>
              )}
              <DropdownMenuItem destructive onSelect={onDelete}>
                <Trash2 />
                Delete project
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </div>
  );
}
