"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import type { Project } from "@/types";
import { WorkspaceSwitcher } from "./workspace-switcher";
import { NavLink } from "./nav-link";
import { PRIMARY_NAV } from "@/lib/config/navigation";
import { useWorkspace } from "@/contexts/workspace-context";
import { listRecentProjects } from "@/lib/api/projects";

/**
 * Main application sidebar (docs/components/sidebar.md).
 * WorkspaceSwitcher · Home · All projects · Recents.
 */
export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname() ?? "";
  const {
    activeWorkspaceId,
    isLoading: isWorkspaceLoading,
    error: workspaceError,
  } = useWorkspace();

  const [recents, setRecents] = React.useState<Project[]>([]);
  const [recentsLoading, setRecentsLoading] = React.useState(true);
  const [recentsError, setRecentsError] = React.useState(false);

  const load = React.useCallback(() => {
    if (isWorkspaceLoading) {
      setRecentsLoading(true);
      return;
    }
    if (!activeWorkspaceId) {
      setRecents([]);
      setRecentsError(Boolean(workspaceError));
      setRecentsLoading(false);
      return;
    }

    setRecentsLoading(true);
    setRecentsError(false);
    void listRecentProjects(activeWorkspaceId, 5)
      .then((nextRecents) => {
        setRecents(nextRecents);
      })
      .catch(() => {
        setRecentsError(true);
      })
      .finally(() => {
        setRecentsLoading(false);
      });
  }, [activeWorkspaceId, isWorkspaceLoading, workspaceError]);

  React.useEffect(() => {
    load();
    const events = ["workspaceChanged", "projectDeleted"];
    events.forEach((e) => window.addEventListener(e, load));
    return () => events.forEach((e) => window.removeEventListener(e, load));
  }, [load]);

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto bg-surface-1 p-3">
      <WorkspaceSwitcher />

      <nav className="flex flex-col gap-1">
        {PRIMARY_NAV.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <NavLink
              key={item.href}
              href={item.href}
              label={item.label}
              icon={item.icon}
              active={active}
              onNavigate={onNavigate}
            />
          );
        })}
      </nav>

      <div className="flex flex-col gap-2">
        <p className="px-3 text-xs font-semibold text-fg-subtle">Recents</p>
        {recentsLoading ? (
          <p className="animate-pulse px-3 text-xs text-fg-subtle">Loading…</p>
        ) : recentsError ? (
          <p className="px-3 text-xs text-danger-text">Couldn't load projects</p>
        ) : recents.length === 0 ? (
          <p className="px-3 text-xs italic text-fg-subtle">No recent projects</p>
        ) : (
          <nav className="flex flex-col">
            {recents.map((project) => (
              <NavLink
                key={project.id}
                href={`/projects/${project.id}/builder`}
                label={project.name}
                compact
                active={pathname === `/projects/${project.id}/builder`}
                onNavigate={onNavigate}
              />
            ))}
          </nav>
        )}
      </div>
    </div>
  );
}
