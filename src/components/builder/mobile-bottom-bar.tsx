"use client";

import { History, Lock, MoreHorizontal, Settings, Share2, Trash2, Upload } from "lucide-react";
import type { BuilderView } from "@/types";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { isBuilderMoreView } from "./builder-more";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

type MobileTab = "chat" | BuilderView;

/** Mobile controls (docs: MobileBottomBar) — shown under lg only. */
export function MobileBottomBar({
  mobileTab,
  onMobileTabChange,
  onOpenMore,
  onPublish,
  onShare,
  onHistory,
  onClearChat,
  canPublish = true,
  canEdit = true,
  canShare = true,
}: {
  mobileTab: MobileTab;
  onMobileTabChange: (t: MobileTab) => void;
  onOpenMore: () => void;
  onPublish: () => void;
  onShare: () => void;
  onHistory: () => void;
  onClearChat: () => void;
  canPublish?: boolean;
  canEdit?: boolean;
  canShare?: boolean;
}) {
  return (
    <div className="flex flex-none items-center justify-between gap-1 border-t border-line bg-canvas px-2 py-2 sm:gap-2 sm:px-3 lg:hidden">
      <SegmentedControl
        className="min-w-0 [&_[role=tab]]:px-1.5 [&_[role=tab]]:font-semibold sm:[&_[role=tab]]:px-2.5"
        size="sm"
        value={mobileTab !== "chat" && isBuilderMoreView(mobileTab) ? "more" : mobileTab}
        onValueChange={(v) => v === "more" ? onOpenMore() : onMobileTabChange(v as MobileTab)}
        options={[
          { value: "chat", label: "Chat" },
          { value: "preview", label: "Preview" },
          { value: "files", label: "Files" },
          { value: "code", label: "Code" },
          { value: "more", label: "More" },
        ]}
      />

      <div className="flex items-center gap-2">
        <Button size="sm" onClick={onPublish} disabled={!canPublish} className="hidden sm:inline-flex">
          {canPublish ? <Upload /> : <Lock />}
          Publish
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="secondary" size="icon-sm" aria-label="More actions">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top">
            <DropdownMenuItem onSelect={onPublish} disabled={!canPublish} className="sm:hidden"><Upload /> Publish</DropdownMenuItem>
            <DropdownMenuItem onSelect={onShare} disabled={!canShare}><Share2 /> Share</DropdownMenuItem>
            <DropdownMenuItem onSelect={onHistory}><History /> History</DropdownMenuItem>
            <DropdownMenuItem onSelect={onClearChat} disabled={!canEdit}><Trash2 /> Clear chat</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onMobileTabChange("settings")}><Settings /> Project settings</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
