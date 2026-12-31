"use client";

import type { Folder } from "@/types";
import { FolderCard } from "./folder-card";

interface FolderListProps {
  folders: Folder[];
  dragEnabled: boolean;
  onOpenFolder: (id: string) => void;
  onEditFolder: (folder: Folder) => void;
  onDeleteFolder: (folder: Folder) => void;
  onRenameFolder: (id: string, name: string) => void;
}

/** Folder row above the projects (docs: FolderList). Collapses to a link when empty. */
export function FolderList({
  folders,
  dragEnabled,
  onOpenFolder,
  onEditFolder,
  onDeleteFolder,
  onRenameFolder,
}: FolderListProps) {
  return (
    <div aria-label="Project folders" className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,148px),158px))] gap-2 border-t border-line pt-4">
      {folders.map((folder) => (
        <FolderCard
          key={folder.id}
          folder={folder}
          dragEnabled={dragEnabled}
          onOpen={() => onOpenFolder(folder.id)}
          onEdit={() => onEditFolder(folder)}
          onDelete={() => onDeleteFolder(folder)}
          onRename={(name) => onRenameFolder(folder.id, name)}
        />
      ))}
    </div>
  );
}
