"use client";

import { useTheme } from "next-themes";
import { Check, ChevronDown, FolderInput, Info, Moon, Pencil, Settings, Sun } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { WorkspaceCredits } from "@/types";
import { compact } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Project-name dropdown (client_requirements §5.4, redesign_strategy §15.3):
 * Credits · Settings · Rename · Move to folder · Details · Appearance.
 * Appearance is functional here because full_app ships a real light theme,
 * lifting the §31.1 block. No connectors / remix / star (explicitly excluded).
 */
export function ProjectNameMenu({
  onSettings,
  projectName,
  onRename,
  onMove,
  onDetails,
  canEdit = true,
  credits,
}: {
  onSettings: () => void;
  projectName: string;
  onRename: () => void;
  onMove: () => void;
  onDetails: () => void;
  canEdit?: boolean;
  credits: WorkspaceCredits | null;
}) {
  const { theme, setTheme } = useTheme();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "group flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-sm font-semibold text-fg outline-none",
            "transition-[background-color,box-shadow] duration-150 ease-out",
            "hover:bg-surface-2 hover:shadow-card",
            "data-[state=open]:bg-surface-2 data-[state=open]:shadow-card",
            "focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
          )}
        >
          <span className="min-w-0 max-w-[10rem] truncate sm:max-w-[16rem]">{projectName}</span>
          <ChevronDown className="size-4 shrink-0 text-fg-subtle transition-[transform,color] duration-150 ease-out group-hover:text-fg-muted group-data-[state=open]:rotate-180 group-data-[state=open]:text-fg-muted" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" className="min-w-60">
        {/* Credits */}
        <div className="flex items-center justify-between px-2.5 py-2 text-xs">
          <span className="text-fg-subtle">Credits</span>
          {credits ? (
            <span className="tabular font-medium text-fg">
              {compact(credits.remaining)} <span className="text-fg-subtle">/ {compact(credits.total)}</span>
            </span>
          ) : (
            <span className="text-fg-subtle">—</span>
          )}
        </div>
        <DropdownMenuSeparator />

        <DropdownMenuItem onSelect={onSettings}>
          <Settings />
          <span className="flex-1">Settings</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onRename} disabled={!canEdit}>
          <Pencil />
          <span className="flex-1">Rename project</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onMove} disabled={!canEdit}>
          <FolderInput />
          <span className="flex-1">Move to folder</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onDetails}>
          <Info />
          <span className="flex-1">Details</span>
        </DropdownMenuItem>

        <DropdownMenuSeparator />
        <DropdownMenuLabel>Appearance</DropdownMenuLabel>
        {(
          [
            { value: "dark", label: "Dark", icon: Moon },
            { value: "light", label: "Light", icon: Sun },
          ] as const
        ).map((opt) => {
          const Icon = opt.icon;
          const active = theme === opt.value;
          return (
            <DropdownMenuItem
              key={opt.value}
              onSelect={(e) => {
                e.preventDefault();
                setTheme(opt.value);
              }}
              className={cn(active && "font-semibold text-fg")}
            >
              <Icon />
              <span className="flex-1">{opt.label}</span>
              {active && <Check className="ml-auto size-4 text-brand" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
