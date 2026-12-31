"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { settingsOrigin } from "@/lib/settings-return";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { UserProfile } from "./user-profile";
import { ChevronLeft, Search, Settings as SettingsIcon } from "lucide-react";
import { WorkspaceSwitcher } from "./workspace-switcher";
import { NavLink } from "./nav-link";
import { SETTINGS_NAV, type NavGroup } from "@/lib/config/navigation";

interface SettingsSidebarProps {
  mode?: "workspace" | "project";
  projectId?: string;
  onNavigate?: () => void;
}

/**
 * Settings rail (docs/components/sidebar.md — SettingsSidebar).
 * Workspace mode mounts the WorkspaceSwitcher; project mode prepends a Project
 * group and links back to the builder.
 */
export function SettingsSidebar({ mode = "workspace", projectId, onNavigate }: SettingsSidebarProps) {
  const pathname = usePathname() ?? "";

  const [origin, setOrigin] = React.useState("/dashboard");
  const [query, setQuery] = React.useState("");
  React.useEffect(() => { setOrigin(settingsOrigin()); }, []);
  const backHref = mode === "project" && projectId ? `/projects/${projectId}/builder` : origin;
  const backLabel = mode === "project" ? "Back to Project" : "Go back";

  const groups: NavGroup[] =
    mode === "project" && projectId
      ? [
          {
            label: "Project",
            items: [
              { label: "Project Settings", href: `/projects/${projectId}/settings`, icon: SettingsIcon },
            ],
          },
          ...SETTINGS_NAV,
        ]
      : SETTINGS_NAV;

  const visibleGroups = groups.map(group => ({
    ...group, items: group.items.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase())),
  })).filter(group => group.items.length);

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto bg-surface-1 p-2">
      <Link
        href={backHref}
        onClick={onNavigate}
        className="flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
      >
        <ChevronLeft className="size-4" aria-hidden />
        {backLabel}
      </Link>

      {mode === "workspace" && <>
        <label className="flex items-center gap-2 rounded-md border border-line px-2.5 py-1.5 text-fg-muted focus-within:border-brand">
          <Search className="size-4" aria-hidden />
          <input type="search" aria-label="Search settings" placeholder="Search settings…" value={query}
            onChange={event => setQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
        </label>
        <WorkspaceSwitcher compact />
      </>}

      <div className="flex flex-col gap-6">
        {visibleGroups.length === 0 && <p className="px-3 text-sm text-fg-muted">No matching settings</p>}
        {visibleGroups.map((group) => (
          <div key={group.label} className="flex flex-col gap-2">
            {group.label && <p className="px-3 text-xs font-semibold text-fg-subtle">{group.label}</p>}
            <nav className="flex flex-col gap-1">
              {group.items.map((item) => (
                <NavLink
                  key={item.href}
                  href={item.href}
                  label={item.label}
                  icon={item.icon}
                  active={pathname === item.href}
                  onNavigate={onNavigate}
                />
              ))}
            </nav>
          </div>
        ))}
      </div>
      {mode === "workspace" && <div className="mt-auto flex items-center gap-1 border-t border-line pt-2">
        <div className="min-w-0 flex-1"><UserProfile compact /></div><ThemeToggle />
      </div>}
    </div>
  );
}
