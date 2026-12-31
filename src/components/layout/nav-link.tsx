"use client";

import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

interface NavLinkProps {
  href: string;
  label: string;
  icon?: LucideIcon;
  active: boolean;
  badge?: React.ReactNode;
  onNavigate?: () => void;
  compact?: boolean;
  leading?: React.ReactNode;
}

/**
 * Shared nav item.
 *
 * DEPARTURE from design_system §13 ("hierarchy through weight and surface, not
 * colour — a selected nav item is never blue"), made at the client's explicit
 * direction: the selected item now carries the accent.
 *
 * Light mode uses the accent's soft pair. Dark mode uses a raised neutral
 * surface, bright foreground text, and a subtle inset edge so the selection
 * belongs to the charcoal sidebar. Purple is reserved for the slim leading bar,
 * giving the item a clear accent without turning the whole row into a violet
 * chip.
 */
export function NavLink({ href, label, icon: Icon, active, badge, onNavigate, compact, leading }: NavLinkProps) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group relative flex items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors",
        compact && "h-8 px-2 py-0",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
        active
          ? "bg-brand-soft font-semibold text-brand-text dark:bg-surface-3 dark:text-fg dark:ring-1 dark:ring-inset dark:ring-line-strong"
          : "font-medium text-fg-muted hover:bg-surface-2 hover:text-fg",
      )}
    >
      {active && (
        <span className="absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-brand" aria-hidden />
      )}
      {Icon && <Icon className="size-[18px] shrink-0" aria-hidden />}
      {leading}
      <span className="flex-1 truncate">{label}</span>
      {badge}
    </Link>
  );
}
