"use client";

import * as React from "react";
import Link from "next/link";
import { useUser } from "@auth0/nextjs-auth0/client";
import { ChevronRight, Ellipsis, ExternalLink, FolderOpen, ListFilter, Network, PanelLeftClose, Search, SquarePen } from "lucide-react";
import { LogoMark } from "@/components/brand/logo";
import { UserProfile } from "@/components/layout/user-profile";
import { WorkspaceOffers } from "@/components/layout/workspace-offers";
import { WorkspaceSwitcher } from "@/components/layout/workspace-switcher";
import { NavLink } from "@/components/layout/nav-link";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { listProjects } from "@/lib/api/projects";
import { useWorkspace } from "@/contexts/workspace-context";
import { useProjectPreferences } from "@/hooks/use-project-preferences";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import type { Project } from "@/types";

export const BUILDER_RAIL_MEDIA = "(min-width: 1152px)";
const RAIL_WIDTH = 256;
const RAIL_COLLAPSE_WIDTH = 120;
const filters = { recent: "Recent", mine: "Created by me", shared: "Shared with me", published: "Published" } as const;
type Filter = keyof typeof filters;
type CurrentProjectActions = { canEdit: boolean; rename: () => void; move: () => void; details: () => void };
const row = "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-fg-muted hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-brand";

export function BuilderNavigation({ docked, drawer, onHide, onCloseDrawer, returnFocus, project, projectId, actions, onSearch, onConnectors }: {
  docked: boolean;
  drawer: boolean;
  onHide: () => void;
  onCloseDrawer: () => void;
  returnFocus: () => void;
  project: Project | null;
  projectId: string;
  actions: CurrentProjectActions;
  onSearch: () => void;
  onConnectors: () => void;
}) {
  const [wide, setWide] = React.useState(true);
  const [dragWidth, setDragWidth] = React.useState<number | null>(null);
  const drag = React.useRef<{ pointerId: number; startX: number } | null>(null);
  const widthAt = (x: number, startX: number) => Math.max(0, Math.min(RAIL_WIDTH, RAIL_WIDTH + x - startX));
  const finishDrag = (event: React.PointerEvent<HTMLDivElement>, cancel = false) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    const close = !cancel && widthAt(event.clientX, drag.current.startX) <= RAIL_COLLAPSE_WIDTH;
    drag.current = null;
    setDragWidth(null);
    if (close) onHide();
  };
  React.useEffect(() => {
    const media = window.matchMedia(BUILDER_RAIL_MEDIA);
    const update = () => setWide(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const content = <WorkspaceRail project={project} projectId={projectId} actions={actions} onHide={wide ? onHide : onCloseDrawer}
    onNavigate={wide ? undefined : onCloseDrawer}
    onSearch={onSearch} onConnectors={onConnectors} />;

  if (!wide) {
    return <Dialog open={drawer} onOpenChange={open => { if (!open) onCloseDrawer(); }}>
      <DialogContent hideClose onCloseAutoFocus={event => { event.preventDefault(); returnFocus(); }}
        className="!inset-y-0 !left-0 !h-dvh !w-[min(256px,calc(100vw-2rem))] !translate-x-0 !translate-y-0 !gap-0 !rounded-none !p-0">
        <DialogTitle className="sr-only">Builder navigation</DialogTitle>
        <DialogDescription className="sr-only">Workspace, projects, search, and account</DialogDescription>
        {content}
      </DialogContent>
    </Dialog>;
  }

  return (
    <div className="relative hidden shrink-0 min-[1152px]:block">
      <aside id="builder-navigation" aria-label="Builder navigation" aria-hidden={!docked} inert={!docked} data-open={docked}
        style={docked && dragWidth !== null ? { width: dragWidth } : undefined}
        className={cn("h-full overflow-hidden border-r border-line bg-surface-1 data-[open=false]:w-0 data-[open=false]:border-r-0 data-[open=true]:w-64",
          dragWidth === null && "motion-safe:transition-[width,border-width] motion-safe:duration-200 motion-safe:ease-out")}>
        <div className="h-full w-[255px]">{content}</div>
      </aside>
      {docked && (
        <div role="separator" aria-label="Resize navigation" aria-controls="builder-navigation" aria-orientation="vertical"
          aria-valuemin={0} aria-valuemax={RAIL_WIDTH} aria-valuenow={dragWidth ?? RAIL_WIDTH}
          tabIndex={0} title="Drag left to hide navigation"
          onPointerDown={event => {
            if (event.button !== 0 || drag.current) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { pointerId: event.pointerId, startX: event.clientX };
            setDragWidth(RAIL_WIDTH);
          }}
          onPointerMove={event => {
            if (drag.current?.pointerId === event.pointerId) setDragWidth(widthAt(event.clientX, drag.current.startX));
          }}
          onPointerUp={event => finishDrag(event)}
          onPointerCancel={event => finishDrag(event, true)}
          onLostPointerCapture={event => finishDrag(event, true)}
          onKeyDown={event => {
            if (event.key !== "Home" && event.key !== "ArrowLeft" && event.key !== "Enter") return;
            event.preventDefault();
            onHide();
          }}
          className="group absolute inset-y-0 right-0 z-20 w-3 translate-x-1/2 cursor-col-resize touch-none outline-none">
          <span aria-hidden className={cn("pointer-events-none absolute inset-y-0 left-1/2 w-px transition-colors group-hover:bg-brand/60 group-focus-visible:bg-brand",
            dragWidth !== null && "bg-brand")} />
        </div>
      )}
    </div>
  );
}

export function WorkspaceRail({ project = null, projectId, actions, projectsActive, className, onHide, onNavigate, onSearch, onConnectors }: {
  project?: Project | null;
  projectId?: string;
  actions?: CurrentProjectActions;
  projectsActive?: boolean;
  className?: string;
  onHide: () => void;
  onNavigate?: () => void;
  onSearch: () => void;
  onConnectors: () => void;
}) {
  const { activeWorkspace, activeWorkspaceId, setActiveWorkspaceId, workspaces, isLoading } = useWorkspace();
  const { user } = useUser();
  const projectWorkspaceId = project?.workspaceId;
  const seeded = React.useRef(false);
  React.useEffect(() => {
    if (seeded.current || isLoading || !projectWorkspaceId) return;
    seeded.current = true;
    if (workspaces.some(workspace => workspace.id === projectWorkspaceId) && activeWorkspaceId !== projectWorkspaceId) {
      setActiveWorkspaceId(projectWorkspaceId);
    }
  }, [activeWorkspaceId, isLoading, projectWorkspaceId, setActiveWorkspaceId, workspaces]);
  const [filter, setFilter] = React.useState<Filter>("recent");
  const [expanded, setExpanded] = React.useState(true);
  const [reload, setReload] = React.useState(0);
  const [result, setResult] = React.useState<{ key: string; items: Project[]; error?: boolean }>();
  const { pinned, hidden, toggle: updatePreference } = useProjectPreferences();

  React.useEffect(() => {
    const refresh = () => setReload(value => value + 1);
    window.addEventListener("projectDeleted", refresh);
    window.addEventListener("projectRenamed", refresh);
    return () => {
      window.removeEventListener("projectDeleted", refresh);
      window.removeEventListener("projectRenamed", refresh);
    };
  }, []);

  const key = JSON.stringify([activeWorkspaceId, filter, reload, user?.sub]);
  React.useEffect(() => {
    if (isLoading || !activeWorkspaceId) return;
    let cancelled = false;
    if (filter === "mine" && !user?.sub) {
      setResult({ key, items: [] });
      return;
    }
    void listProjects({
      workspaceId: activeWorkspaceId,
      sortBy: filter === "recent" ? "lastViewedAt" : "updatedAt",
      scope: filter === "published" || filter === "shared" ? filter : undefined,
      creatorId: filter === "mine" ? user?.sub : undefined,
      limit: filter === "recent" ? 30 : 5,
    }).then(({ items }) => {
      if (!cancelled) setResult({ key, items });
    }, () => {
      if (!cancelled) setResult({ key, items: [], error: true });
    });
    return () => { cancelled = true; };
  }, [activeWorkspaceId, filter, isLoading, key, user?.sub]);

  const ready = result?.key === key ? result : undefined;
  const items = ready?.items ?? [];
  const listed = filter === "recent"
    ? [
        ...items.filter(item => pinned.includes(item.id) && !hidden.includes(item.id)),
        ...items.filter(item => !pinned.includes(item.id) && !hidden.includes(item.id)),
      ].slice(0, 5)
    : items;
  const currentBelongsHere = project && (project.workspaceId === activeWorkspaceId || !activeWorkspaceId);
  const projects = filter === "recent" && currentBelongsHere && !listed.some(item => item.id === project.id) && !hidden.includes(project.id)
    ? [project, ...listed].slice(0, 5) : listed;
  const libraryHref = filter === "recent" ? "/projects" : `/projects?scope=${filter}`;

  return <div className={cn("flex h-full min-h-0 flex-col bg-surface-1", className)}>
    <div className="flex h-12 shrink-0 items-center px-2.5">
      <button type="button" aria-label="Hide navigation" title="Hide navigation" onClick={onHide}
        className="group grid size-7 place-items-center rounded-md hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-brand">
        <LogoMark className="!size-4 group-hover:hidden" />
        <PanelLeftClose className="hidden size-4 group-hover:block" aria-hidden />
      </button>
    </div>
    <div className="shrink-0 px-2"><WorkspaceSwitcher compact /></div>
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 pt-2">
      <nav aria-label="Workspace" className="mb-3">
        <Link className={row} href="/dashboard?new=1#new" onClick={onNavigate}><SquarePen className="size-4" /> New</Link>
        <button id="builder-search-button" type="button" className={row} onClick={onSearch}><Search className="size-4" /> Search <kbd className="ml-auto text-[10px] text-fg-subtle">Ctrl K</kbd></button>
        <Link className={cn(row, projectsActive && "bg-surface-3 text-fg")} aria-current={projectsActive ? "page" : undefined}
          href="/projects" onClick={onNavigate}><FolderOpen className="size-4" /> Projects</Link>
        <button type="button" className={row} onClick={onConnectors}><Network className="size-4" /> Connectors</button>
      </nav>
      <section aria-label="Recent projects">
        <div className="flex h-7 items-center">
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}
            className="flex h-full flex-1 items-center gap-1 rounded-md px-2 text-left text-xs text-fg-muted hover:text-fg">
            Projects <ChevronRight className={cn("size-3", expanded && "rotate-90")} />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" title={filters[filter]} aria-label="Filter projects" className="grid size-6 place-items-center rounded-md text-fg-muted hover:bg-surface-2"><ListFilter className="size-4" /></button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup value={filter} onValueChange={value => setFilter(value as Filter)}>
                {Object.entries(filters).map(([value, label]) => <DropdownMenuRadioItem key={value} value={value}>{label}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
              <DropdownMenuItem asChild><Link href={libraryHref} onClick={onNavigate}>See all projects</Link></DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {expanded && <>
          {projects.map(item => {
            const href = `/projects/${encodeURIComponent(item.id)}/builder`;
            return <div key={item.id} className="group/project relative">
              <NavLink href={href} label={item.name} active={item.id === projectId} compact onNavigate={onNavigate}
                leading={<span className="grid size-5 shrink-0 place-items-center rounded border border-line bg-surface-3 text-[10px]">{item.name.charAt(0).toUpperCase()}</span>}
                badge={<span className="w-5 shrink-0" />} />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" aria-label={`Actions for ${item.name}`} className="absolute right-1 top-1 grid size-6 place-items-center rounded-md text-fg-muted opacity-0 hover:bg-surface-3 focus-visible:opacity-100 group-hover/project:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"><Ellipsis className="size-4" /></button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" side="right">
                  <DropdownMenuItem asChild><Link href={href} target="_blank" rel="noopener"><ExternalLink /> Open in new tab</Link></DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => {
                    void navigator.clipboard.writeText(new URL(href, window.location.origin).href).then(
                      () => toast({ title: "Project link copied" }),
                      () => toast({ title: "Couldn't copy the project link", variant: "destructive" }),
                    );
                  }}>Copy project link</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => updatePreference(item.id, "pinned")}>{pinned.includes(item.id) ? "Unpin" : "Pin to recents"}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => updatePreference(item.id, "hidden")}>{hidden.includes(item.id) ? "Show in recents" : "Hide from recents"}</DropdownMenuItem>
                  {item.id === projectId && actions && <>
                    {actions.canEdit && <>
                      <DropdownMenuItem onSelect={() => { onNavigate?.(); actions.rename(); }}>Rename project</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => { onNavigate?.(); actions.move(); }}>Move to folder</DropdownMenuItem>
                    </>}
                    <DropdownMenuItem onSelect={() => { onNavigate?.(); actions.details(); }}>Project details</DropdownMenuItem>
                  </>}
                  <DropdownMenuItem asChild><Link href={`/projects/${encodeURIComponent(item.id)}/settings`} onClick={onNavigate}>Project settings</Link></DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>;
          })}
          {!projects.length && <p className="px-2 py-1 text-xs text-fg-subtle">
            {isLoading || (activeWorkspaceId && !ready) ? "Loading projects…" : ready?.error ? <button type="button" className="underline" onClick={() => setReload(value => value + 1)}>Couldn't load projects. Retry</button> : "No projects here yet."}
          </p>}
          <Link href={libraryHref} className={cn(row, "text-xs")} onClick={onNavigate}>See all projects</Link>
        </>}
      </section>
    </div>
    {activeWorkspace && <WorkspaceOffers key={activeWorkspace.id} workspace={activeWorkspace} onNavigate={onNavigate} />}
    <div className="shrink-0 border-t border-line p-2"><UserProfile compact /></div>
  </div>;
}
