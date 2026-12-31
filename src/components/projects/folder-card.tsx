"use client";

import * as React from "react";
import { useDroppable } from "@dnd-kit/core";
import { Folder as FolderIcon, Lock, MoreVertical, Pencil, Settings2, Trash2 } from "lucide-react";
import type { Folder } from "@/types";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

interface FolderCardProps {
  folder: Folder;
  dragEnabled: boolean;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onRename: (name: string) => void;
}

/** Folder chip — a droppable target for projects (docs: FolderCard). */
export function FolderCard({ folder, dragEnabled, onOpen, onEdit, onDelete, onRename }: FolderCardProps) {
  const { isOver, setNodeRef } = useDroppable({
    id: `folder-${folder.id}`,
    disabled: !dragEnabled,
  });
  const [renaming, setRenaming] = React.useState(false);
  const [value, setValue] = React.useState(folder.name);

  const commit = () => {
    const trimmed = value.trim();
    if (trimmed && trimmed !== folder.name) onRename(trimmed);
    else setValue(folder.name);
    setRenaming(false);
  };

  return (
    <div
      ref={setNodeRef}
      className={cn(
        "group flex h-[42px] items-center gap-1 rounded-xl border bg-surface-1 px-2 transition-colors",
        isOver ? "border-brand bg-surface-2" : "border-line hover:border-line-strong hover:bg-surface-2 hover:shadow-card-hover",
      )}
    >
      {renaming ? (
        <Input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") {
              setValue(folder.name);
              setRenaming(false);
            }
          }}
          aria-label="Folder name"
          className="h-7 min-w-0 flex-1 px-1.5"
        />
      ) : (
        <button
          type="button"
          onClick={onOpen}
          className="flex h-full min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-brand"
        >
          <FolderIcon aria-hidden className="size-4 shrink-0 text-fg-muted" />
          <span className="truncate text-[13px] font-medium text-fg">{folder.name}</span>
          {folder.isPersonal && <Lock className="size-3 shrink-0 text-fg-subtle" />}
        </button>
      )}

      {!renaming && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`${folder.name} options`}
              className="grid size-6 shrink-0 place-items-center rounded-md text-fg-muted opacity-0 transition-opacity hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand group-hover:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"
            >
              <MoreVertical className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onEdit}>
              <Settings2 />
              Edit
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setRenaming(true)}>
              <Pencil />
              Rename
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem destructive onSelect={onDelete}>
              <Trash2 />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
