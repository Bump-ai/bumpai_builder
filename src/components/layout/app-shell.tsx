"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { Menu } from "lucide-react";
import { MainHeader } from "./main-header";
import { Sidebar } from "./sidebar";
import { SettingsSidebar } from "./settings-sidebar";
import { WorkspaceShell } from "./workspace-shell";

/**
 * Standard authenticated shell (docs/architecture/layouts.md — MainLayout).
 * Header + a left rail whose contents depend on the route (main nav vs the
 * settings rail). The shell is `h-screen … overflow-hidden`; only <main> scrolls.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "";
  if (pathname === "/projects" || pathname === "/dashboard") {
    return <WorkspaceShell projectsActive={pathname === "/projects"}>{children}</WorkspaceShell>;
  }
  return <StandardShell pathname={pathname}>{children}</StandardShell>;
}

function StandardShell({ children, pathname }: { children: React.ReactNode; pathname: string }) {
  const [drawerOpen, setDrawerOpen] = React.useState(false);

  // Close the mobile drawer whenever the route changes.
  React.useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  const projectSettingsMatch = /^\/projects\/([^/]+)\/settings\/?$/.exec(pathname);
  const isSettings = pathname === "/settings" || pathname.startsWith("/settings/");

  const renderSidebar = (onNavigate?: () => void) => {
    let inner: React.ReactNode;
    if (projectSettingsMatch) {
      inner = <SettingsSidebar mode="project" projectId={projectSettingsMatch[1]} onNavigate={onNavigate} />;
    } else if (isSettings) {
      inner = <SettingsSidebar mode="workspace" onNavigate={onNavigate} />;
    } else {
      inner = <Sidebar onNavigate={onNavigate} />;
    }
    return <React.Suspense fallback={<div className="h-full bg-surface-1" />}>{inner}</React.Suspense>;
  };

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-canvas">
      {isSettings ? <button type="button" onClick={() => setDrawerOpen(true)}
        aria-label="Open settings navigation" className="flex w-fit items-center gap-2 px-4 py-2 text-sm md:hidden">
        <Menu className="size-4" /> Settings
      </button> : <MainHeader onMenuClick={() => setDrawerOpen(true)} />}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Desktop rail */}
        <aside className="hidden w-64 flex-none border-r border-line md:block">
          {renderSidebar()}
        </aside>

        {/* Mobile drawer */}
        {drawerOpen && (
          <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true">
            <button
              type="button"
              aria-label="Close navigation menu"
              onClick={() => setDrawerOpen(false)}
              className="absolute inset-0 bg-canvas/70 backdrop-blur-sm"
            />
            <div className="absolute inset-y-0 left-0 w-64 border-r border-line bg-surface-1 shadow-overlay animate-slide-up-fade">
              {renderSidebar(() => setDrawerOpen(false))}
            </div>
          </div>
        )}

        <main className={`min-w-0 flex-1 overflow-y-auto ${isSettings ? "md:rounded-l-2xl md:border md:border-line" : ""}`}>{children}</main>
      </div>
    </div>
  );
}
