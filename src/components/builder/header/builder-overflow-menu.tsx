"use client";

import { History, MoreHorizontal, Settings, Trash2 } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";

/**
 * Builder overflow menu (client_requirements §5.7): exactly three items —
 * History · Clear chat · Project settings. History lives here, not pinned to
 * the screen edge (§9.4).
 *
 * It now lives at the top-right of the chat panel rather than in the top bar's
 * left region, so it is right-anchored (`align="end"`) — anchored to `start` it
 * would open off the panel's right edge.
 */
export function BuilderOverflowMenu({
  onSettings,
  onHistory,
  onClearChat,
  canEdit = true,
}: {
  onSettings: () => void;
  onHistory: () => void;
  onClearChat: () => void;
  canEdit?: boolean;
}) {
  return (
    <DropdownMenu>
      <Tooltip label="More actions">
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="More actions"
            className="grid size-8 place-items-center rounded-md text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <MoreHorizontal className="size-4" />
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onHistory}>
          <History />
          History
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onClearChat} disabled={!canEdit}>
          <Trash2 />
          Clear chat
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onSettings}>
          <Settings />
          Project settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
