"use client";

import * as React from "react";
import { ChevronDown, FolderInput, Trash2, X } from "lucide-react";
import type { Folder } from "@/types";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

/** Bulk-action toolbar shown in selection mode (docs: SelectionToolbar). */
export function SelectionToolbar({
  selectedCount,
  folders,
  onBulkMove,
  onBulkDelete,
  onCancel,
}: {
  selectedCount: number;
  folders: Folder[];
  onBulkMove: (folderId: string | null) => void;
  onBulkDelete: () => void;
  onCancel: () => void;
}) {
  const [confirmOpen, setConfirmOpen] = React.useState(false);

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line-strong bg-surface-2 px-3 py-3 sm:flex-row sm:items-center sm:px-4">
      <span className="text-sm font-medium text-fg">
        {selectedCount} {selectedCount === 1 ? "app" : "apps"} selected
      </span>

      <div className="grid w-full grid-cols-2 gap-2 sm:ml-auto sm:flex sm:w-auto sm:items-center">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="secondary"
              size="sm"
              className="col-span-2 w-full sm:w-auto"
              disabled={selectedCount === 0}
            >
              <FolderInput />
              Move to folder
              <ChevronDown className="size-4 text-fg-subtle" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onBulkMove(null)}>Root (no folder)</DropdownMenuItem>
            {folders.length > 0 && <DropdownMenuSeparator />}
            {folders.map((folder) => (
              <DropdownMenuItem key={folder.id} onSelect={() => onBulkMove(folder.id)}>
                {folder.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <Button
          variant="ghost"
          size="sm"
          className="w-full text-danger-text hover:text-danger-text sm:w-auto"
          disabled={selectedCount === 0}
          onClick={() => setConfirmOpen(true)}
        >
          <Trash2 />
          Delete
        </Button>

        <Button variant="ghost" size="sm" className="w-full sm:w-auto" onClick={onCancel}>
          <X />
          Cancel
        </Button>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Delete ${selectedCount} ${selectedCount === 1 ? "app" : "apps"}?`}
        description="This permanently removes the selected apps and their history. This action cannot be undone."
        confirmText="Delete"
        icon="trash"
        onConfirm={() => {
          setConfirmOpen(false);
          onBulkDelete();
        }}
      />
    </div>
  );
}
