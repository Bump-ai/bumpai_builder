"use client";

import * as React from "react";
import { Folder as FolderIcon, FolderMinus } from "lucide-react";
import type { Folder } from "@/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";

/** Move a single project into a folder or back to root (docs: MoveToFolderModal). */
export function MoveToFolderModal({
  open,
  onOpenChange,
  folders,
  onMove,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  folders: Folder[];
  onMove: (folderId: string | null) => Promise<void>;
}) {
  const [moving, setMoving] = React.useState(false);
  React.useEffect(() => {
    if (open) setMoving(false);
  }, [open]);
  const choose = async (folderId: string | null) => {
    if (moving) return;
    setMoving(true);
    try {
      await onMove(folderId);
      onOpenChange(false);
    } catch {
      setMoving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Move to folder</DialogTitle>
          <DialogDescription>Choose where this app should live.</DialogDescription>
        </DialogHeader>

        <div className="flex max-h-80 flex-col gap-1 overflow-y-auto">
          <button
            type="button"
            onClick={() => void choose(null)}
            disabled={moving}
            className="flex items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm transition-colors hover:bg-surface-3"
          >
            <FolderMinus className="size-4 text-fg-subtle" />
            <span className="font-medium text-fg">Root (no folder)</span>
          </button>

          {folders.length === 0 ? (
            <EmptyState icon={<FolderIcon />} title="No folders yet" description="Create a folder to organise your apps." />
          ) : (
            folders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                onClick={() => void choose(folder.id)}
                disabled={moving}
                className="flex items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm transition-colors hover:bg-surface-3"
              >
                <FolderIcon className="size-4 text-fg-subtle" />
                <span className="flex-1 truncate font-medium text-fg">{folder.name}</span>
                <span className="tabular text-xs text-fg-subtle">{folder.projectCount}</span>
              </button>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
