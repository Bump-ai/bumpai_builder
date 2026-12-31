"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Menu } from "lucide-react";
import { WorkspaceRail } from "@/components/builder/builder-navigation";
import { BuilderConnectors, BuilderSearch, type BuilderCommand } from "@/components/builder/builder-navigation-dialogs";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { dashboardConnectorsEvent, type DashboardConnectorTarget } from "@/components/builder/chat/dashboard-add-menu";

export function WorkspaceShell({ children, projectsActive }: { children: React.ReactNode; projectsActive: boolean }) {
  const router = useRouter();
  const [docked, setDocked] = React.useState(true);
  const [drawer, setDrawer] = React.useState(false);
  const [dialog, setDialog] = React.useState<"search" | "connectors" | null>(null);
  const [projectView, setProjectView] = React.useState<"data" | "auth" | "supabase" | "payments">();
  const [connectorReturn, setConnectorReturn] = React.useState<{ connector: string; result?: 'connected' | 'error' }>();
  const toggle = React.useRef<HTMLButtonElement>(null);
  const rail = React.useRef<HTMLElement>(null);
  const dialogTrigger = React.useRef<HTMLElement | null>(null);
  const choosingProject = React.useRef(false);
  const openingDialog = React.useRef(false);

  React.useEffect(() => {
    try { setDocked(localStorage.getItem("bump:builder:rail") !== "closed"); } catch { /* Default to open. */ }
    const media = window.matchMedia("(min-width: 768px)");
    const closeDrawer = () => setDrawer(false);
    media.addEventListener("change", closeDrawer);
    return () => media.removeEventListener("change", closeDrawer);
  }, []);

  React.useEffect(() => {
    const url = new URL(window.location.href);
    const connector = url.searchParams.get('connector');
    if (url.pathname !== '/dashboard' || (connector !== 'google_search_console' && connector !== 'supabase')) return;
    const value = url.searchParams.get(connector === 'supabase' ? 'supabase' : 'google');
    setConnectorReturn({ connector, result: value === 'connected' || value === 'error' ? value : undefined });
    setDialog('connectors');
    for (const param of ['connector', 'google', 'googleResult', 'supabase']) url.searchParams.delete(param);
    window.history.replaceState(window.history.state, '', url);
  }, []);

  const openDialog = React.useCallback((next: "search" | "connectors") => {
    dialogTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openingDialog.current = true;
    setDrawer(false);
    setProjectView(undefined);
    setConnectorReturn(undefined);
    setDialog(next);
  }, []);

  React.useEffect(() => {
    const openConnectors = (event: Event) => {
      openDialog("connectors");
      const connector = (event as CustomEvent<{ connector?: DashboardConnectorTarget }>).detail?.connector;
      if (connector) setConnectorReturn({ connector });
    };
    window.addEventListener(dashboardConnectorsEvent, openConnectors);
    return () => window.removeEventListener(dashboardConnectorsEvent, openConnectors);
  }, [openDialog]);

  React.useEffect(() => {
    const search = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openDialog("search");
      }
    };
    window.addEventListener("keydown", search);
    return () => window.removeEventListener("keydown", search);
  }, [openDialog]);

  const setRail = (open: boolean) => {
    setDocked(open);
    try { localStorage.setItem("bump:builder:rail", open ? "open" : "closed"); } catch { /* Use session state. */ }
    requestAnimationFrame(() => {
      if (open) rail.current?.querySelector("button")?.focus();
      else toggle.current?.focus();
    });
  };
  const closeDialog = () => { openingDialog.current = false; setDialog(null); };
  const restoreFocus = () => {
    const target = dialogTrigger.current;
    if (target?.isConnected && target.getClientRects().length) target.focus();
    else toggle.current?.focus();
  };
  const commands: BuilderCommand[] = [
    { label: "New project", group: "Go to", action: () => router.push("/dashboard?new=1#new") },
    { label: "Projects", group: "Go to", action: () => router.push("/projects") },
    { label: "Documentation", group: "Go to", action: () => router.push("/docs") },
    { label: "Account settings", group: "Settings", action: () => router.push("/settings/account") },
  ];
  const railProps = {
    projectsActive,
    className: "bg-canvas",
    onSearch: () => openDialog("search"),
    onConnectors: () => openDialog("connectors"),
  };

  return (
    <div className="flex h-dvh overflow-hidden bg-canvas">
      {docked && <aside ref={rail} aria-label="Workspace navigation" className="hidden w-64 shrink-0 md:block">
        <WorkspaceRail {...railProps} onHide={() => setRail(false)} />
      </aside>}
      <div className="flex min-w-0 flex-1 flex-col p-1.5 md:pr-2 md:pl-0">
        <div className={docked ? "md:hidden" : ""}>
          <button ref={toggle} type="button" aria-label="Show navigation" onClick={() => {
            if (window.matchMedia("(min-width: 768px)").matches) setRail(true);
            else setDrawer(true);
          }} className="mb-1 grid size-8 place-items-center rounded-md text-fg-muted hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-brand">
            <Menu className="size-4" />
          </button>
        </div>
        <main className="min-h-0 flex-1 overflow-y-auto rounded-2xl border border-line bg-surface-1">{children}</main>
      </div>
      <Dialog open={drawer} onOpenChange={setDrawer}>
        <DialogContent hideClose className="!inset-y-0 !left-0 !h-dvh !w-[min(256px,calc(100vw-2rem))] !translate-x-0 !translate-y-0 !gap-0 !rounded-none !p-0"
          onCloseAutoFocus={event => { event.preventDefault(); if (!openingDialog.current) toggle.current?.focus(); }}>
          <DialogTitle className="sr-only">Workspace navigation</DialogTitle>
          <DialogDescription className="sr-only">Projects, workspace, and account</DialogDescription>
          <WorkspaceRail {...railProps} onHide={() => setDrawer(false)} onNavigate={() => setDrawer(false)} />
        </DialogContent>
      </Dialog>
      <BuilderSearch open={dialog === "search"} onClose={closeDialog} restoreFocus={restoreFocus}
        current={null} commands={projectView ? [] : commands} projectView={projectView} />
      <BuilderConnectors open={dialog === "connectors"} onClose={closeDialog}
        initialStripe={connectorReturn?.connector === 'stripe'}
        initialShopify={connectorReturn?.connector === 'shopify'}
        initialResend={connectorReturn?.connector === 'resend'}
        initialGithub={connectorReturn?.connector === 'github'}
        initialGoogle={connectorReturn?.connector === 'google_search_console'} googleResult={connectorReturn?.connector === 'google_search_console' ? connectorReturn.result : undefined}
        initialSupabase={connectorReturn?.connector === 'supabase'} oauthResult={connectorReturn?.connector === 'supabase' ? connectorReturn.result : undefined}
        onTryShopify={() => {
          choosingProject.current = true;
          closeDialog();
          router.push('/dashboard?new=1&connectorDraft=shopify#new');
          window.dispatchEvent(new Event('bump:try-shopify'));
        }}
        onTryDatabase={() => {
          choosingProject.current = true;
          closeDialog();
          router.push('/dashboard?new=1&connectorDraft=database#new');
          window.dispatchEvent(new Event('bump:try-native-database'));
        }} restoreFocus={() => {
        if (!choosingProject.current) restoreFocus();
        choosingProject.current = false;
      }} onTool={view => {
        choosingProject.current = true;
        setProjectView(view);
        setDialog("search");
      }} />
    </div>
  );
}
