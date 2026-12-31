"use client";

import * as React from "react";
import Link from "next/link";
import { Building2, Check, ChevronDown, ChevronsUpDown, Plus, Settings, UserPlus } from "lucide-react";
import type { Workspace } from "@/types";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useWorkspace } from "@/contexts/workspace-context";
import { useProfile } from "@/contexts/profile-context";
import { compact } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Workspace switcher (docs/components/topbar.md §3, sidebar.md).
 * Trigger: workspace icon + name ("<Name>'s Workspace") + role. Dropdown:
 * info card with member count, Settings/Invite, a credits progress bar
 * (used / remaining, §5.1), the workspace list with a checkmark on the active
 * one, and "Create new workspace". Refetches on the `refreshWorkspaces` event.
 */
export function WorkspaceSwitcher({ compact: dense = false }: { compact?: boolean }) {
  const { workspaces, activeWorkspace, activeWorkspaceId, setActiveWorkspaceId, isLoading, refresh } = useWorkspace();
  const { profile } = useProfile();
  const userAvatar = profile?.avatar ?? null;

  React.useEffect(() => {
    const handler = () => void refresh();
    window.addEventListener("refreshWorkspaces", handler);
    return () => window.removeEventListener("refreshWorkspaces", handler);
  }, [refresh]);

  const credits = activeWorkspace?.credits ?? null;
  const usedPct = credits && credits.total > 0 ? (credits.used / credits.total) * 100 : 0;

  // Loading skeleton until the workspace resolves (docs: topbar.md §3).
  if (isLoading && !activeWorkspace) {
    return <Skeleton className={dense ? "h-8 w-full rounded-md" : "h-[46px] w-full rounded-md"} />;
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex w-full items-center gap-2.5 rounded-md border border-line bg-surface-1 px-2.5 py-2 text-left transition-[background-color,border-color,box-shadow] duration-150 ease-out",
            "hover:border-line-strong hover:bg-surface-2 hover:shadow-card-hover",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
            "data-[state=open]:border-line-strong data-[state=open]:bg-surface-2 data-[state=open]:shadow-card-hover",
            dense && "h-8 gap-2 rounded-xl px-1.5 py-0",
          )}
        >
          <WorkspaceIcon workspace={activeWorkspace} size={dense ? "xs" : "sm"} userAvatar={userAvatar} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-semibold text-fg">
              {activeWorkspace ? formatWorkspaceName(activeWorkspace.name) : "No workspace"}
            </span>
            {!dense && <span className="truncate text-xs capitalize text-fg-subtle">
              {activeWorkspace ? activeWorkspace.role : "Create one to get started"}
            </span>}
          </span>
          {dense ? <ChevronDown className="mr-1 size-3.5 shrink-0 text-fg-subtle" aria-hidden /> : <ChevronsUpDown className="size-4 shrink-0 text-fg-subtle" aria-hidden />}
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" className="w-[--radix-dropdown-menu-trigger-width] min-w-72">
        {activeWorkspace && (
          <>
            {/* Info card: icon + name + member count */}
            <div className="flex items-center gap-2.5 px-2.5 py-2">
              <WorkspaceIcon workspace={activeWorkspace} size="default" userAvatar={userAvatar} />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-semibold text-fg">{formatWorkspaceName(activeWorkspace.name)}</span>
                <span className="truncate text-xs text-fg-subtle">
                  {activeWorkspace.memberCount} {activeWorkspace.memberCount === 1 ? "member" : "members"}
                </span>
              </div>
            </div>

            {/* Settings + Invite, side by side */}
            <div className="flex items-center gap-2 px-2.5 pb-2">
              <Button asChild variant="secondary" size="sm" className="flex-1">
                <Link href="/settings/workspace">
                  <Settings />
                  Settings
                </Link>
              </Button>
              <Button asChild variant="secondary" size="sm" className="flex-1">
                <Link href="/settings/members">
                  <UserPlus />
                  Invite
                </Link>
              </Button>
            </div>

            {/* Credits: progress bar + remaining / used (§5.1, §9.5) */}
            <div className="mx-2.5 mb-1 flex flex-col gap-2 rounded-md border border-line bg-surface-1 px-3 py-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-fg-muted">Credits</span>
                {credits ? (
                  <span className="tabular font-medium text-fg">
                    {compact(credits.used)} <span className="text-fg-subtle">/ {compact(credits.total)}</span>
                  </span>
                ) : (
                  <span className="text-fg-subtle">Not available</span>
                )}
              </div>
              {credits && (
                <>
                  <Progress value={usedPct} />
                  <div className="flex items-center justify-between text-xs text-fg-subtle">
                    <span>
                      <span className="tabular font-medium text-fg">{compact(credits.remaining)}</span> remaining
                    </span>
                    <span>
                      <span className="tabular font-medium text-fg">{compact(credits.used)}</span> used
                    </span>
                  </div>
                </>
              )}
            </div>
            <DropdownMenuSeparator />
          </>
        )}

        <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
        {workspaces.length === 0 && (
          <p className="px-2.5 py-1.5 text-xs text-fg-subtle">You&apos;re not in any workspace yet.</p>
        )}
        {workspaces.map((ws) => {
          const isActive = ws.id === activeWorkspaceId;
          return (
            <DropdownMenuItem
              key={ws.id}
              onSelect={() => setActiveWorkspaceId(ws.id)}
              aria-current={isActive ? "true" : undefined}
              // The active workspace follows the sidebar's selected-item language:
              // an accent tint in light mode, but a raised neutral surface in dark
              // mode. The workspace icon and check retain the accent, so selection
              // remains unmistakable without turning the whole row purple.
              className={cn(
                isActive &&
                  "bg-brand-soft font-semibold text-brand-text focus:bg-brand-soft focus:text-brand-text dark:bg-surface-3 dark:text-fg dark:ring-1 dark:ring-inset dark:ring-line-strong dark:focus:bg-surface-3 dark:focus:text-fg",
              )}
            >
              <WorkspaceIcon workspace={ws} size="xs" />
              <span className="flex-1 truncate">{formatWorkspaceName(ws.name)}</span>
              {isActive && <Check className="ml-auto size-4 shrink-0 dark:text-brand-text" />}
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        {dense && <DropdownMenuItem asChild><Link href="/settings/billing">Plan &amp; billing</Link></DropdownMenuItem>}
        <DropdownMenuItem asChild>
          <Link href="/workspaces/new">
            <Plus />
            <span className="flex-1">Create new workspace</span>
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const ICON_SIZES = {
  xs: { tile: "size-5", icon: "size-3" },
  sm: { tile: "size-7", icon: "size-4" },
  default: { tile: "size-9", icon: "size-[18px]" },
} as const;

/**
 * Workspace icon (docs: topbar.md §3 — "workspace avatar (image or Building2)").
 * Shows the workspace's own image when set, else the current user's profile
 * avatar when one exists, and only falls back to the Building2 tile when no
 * image is available.
 */
function WorkspaceIcon({
  workspace,
  size,
  userAvatar,
}: {
  workspace: Workspace | null;
  size: keyof typeof ICON_SIZES;
  userAvatar?: string | null;
}) {
  const image = workspace?.avatar ?? userAvatar ?? null;
  if (image) {
    return <Avatar name={workspace?.name ?? "Workspace"} src={image} size={size} className="shrink-0" />;
  }
  // The fallback tile is the ACCENT, not another grey chip. Unstyled it was
  // `surface-2` on a `surface-1` rail — a one-step lift that read as no icon at
  // all. A white glyph on `brand` measures 6.12:1 on light and 4.85:1 on dark.
  const s = ICON_SIZES[size];
  return (
    <span className={cn("grid shrink-0 place-items-center rounded-md bg-brand text-brand-fg", s.tile)}>
      <Building2 className={s.icon} aria-hidden />
    </span>
  );
}

/**
 * Display the workspace name in the documented "<Name>'s Workspace" form
 * (client_requirements §5.1 example "Ana's Workspace"). Names that already read
 * as a workspace (contain "workspace") are shown verbatim so explicitly-named
 * workspaces are never altered.
 */
function formatWorkspaceName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "Workspace";
  if (/workspace/i.test(trimmed)) return trimmed;
  return `${trimmed}'s Workspace`;
}
