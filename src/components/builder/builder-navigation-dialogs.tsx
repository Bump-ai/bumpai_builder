"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, ChevronRight, FolderOpen, Search } from "lucide-react";
import { useWorkspace } from "@/contexts/workspace-context";
import { listProjects } from "@/lib/api/projects";
import { ProjectThumbnail } from "@/components/projects/project-thumbnail";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { ConnectorCatalog } from "./connector-catalog";
import { cn } from "@/lib/utils";
import type { Project } from "@/types";

export type BuilderCommand = { label: string; group: string; action: () => void; keywords?: string };
type SearchResult = BuilderCommand & { project?: Project };

export function BuilderSearch({ open, onClose, restoreFocus, current, commands, projectView }: {
  open: boolean;
  onClose: () => void;
  restoreFocus: () => void;
  current: Project | null;
  commands: BuilderCommand[];
  projectView?: "data" | "auth" | "supabase" | "payments";
}) {
  const router = useRouter();
  const { activeWorkspaceId } = useWorkspace();
  const [query, setQuery] = React.useState("");
  const [selected, setSelected] = React.useState(0);
  const [retry, setRetry] = React.useState(0);
  const [result, setResult] = React.useState<{ key: string; projects: Project[]; error?: boolean }>();
  const input = React.useRef<HTMLInputElement>(null);
  const listId = React.useId();
  const normalized = query.trim().toLowerCase();
  const key = JSON.stringify([activeWorkspaceId, normalized, retry]);
  React.useEffect(() => {
    if (!open || !activeWorkspaceId) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void listProjects({ workspaceId: activeWorkspaceId, search: normalized || undefined, sortBy: "lastViewedAt", limit: normalized ? 12 : 5 })
        .then(({ items }) => { if (!cancelled) setResult({ key, projects: items }); },
          () => { if (!cancelled) setResult({ key, projects: [], error: true }); });
    }, normalized ? 160 : 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [activeWorkspaceId, key, normalized, open]);

  const fetched = result?.key === key ? result : undefined;
  const projects = fetched?.projects ?? [];
  const currentMatches = current && (!activeWorkspaceId || current.workspaceId === activeWorkspaceId) &&
    current.name.toLowerCase().includes(normalized) && !projects.some(project => project.id === current.id);
  const results: SearchResult[] = [
    ...(currentMatches ? [current, ...projects] : projects).map(project => ({
      label: project.name,
      group: normalized ? "Projects" : "Recent projects",
      action: () => router.push(`/projects/${encodeURIComponent(project.id)}/builder${projectView === "supabase" ? "?connector=supabase" : projectView ? `?view=${projectView}` : ""}`),
      project,
    })),
    ...commands.filter(command => `${command.label} ${command.group} ${command.keywords ?? ""}`.toLowerCase().includes(normalized)),
  ];
  const index = Math.min(selected, Math.max(0, results.length - 1));
  const active = results[index];
  function choose(item: SearchResult) {
    onClose();
    setQuery("");
    setSelected(0);
    item.action();
  }

  return <Dialog open={open} onOpenChange={next => {
    if (!next) { onClose(); setQuery(""); setSelected(0); }
  }}>
    <DialogContent data-builder-search className="max-w-[700px] gap-0 overflow-hidden p-0"
      onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus(); }}
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}>
      <DialogTitle className="sr-only">{projectView ? "Choose a project" : "Search"}</DialogTitle>
      <DialogDescription className="sr-only">{projectView ? "Choose which project to open this tool in" : "Search projects, settings, and tools"}</DialogDescription>
      <div className="flex h-14 items-center gap-3 border-b border-line pl-4 pr-14">
        <Search className="size-4 shrink-0 text-fg-muted" />
        <input ref={input} role="combobox" aria-label="Search projects, settings and tools" aria-autocomplete="list" aria-expanded="true" aria-controls={listId}
          aria-activedescendant={active ? `${listId}-${index}` : undefined}
          value={query} onChange={event => { setQuery(event.target.value); setSelected(0); }}
          onKeyDown={event => {
            if (!results.length) return;
            if (event.key === "Enter") { event.preventDefault(); choose(active); }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const next = (index + (event.key === "ArrowDown" ? 1 : results.length - 1)) % results.length;
              setSelected(next);
              document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: "nearest" });
            }
          }}
          placeholder="Search projects, settings, and more…" className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none" />
      </div>
      <div className="flex min-h-[min(320px,55dvh)]">
        <div id={listId} role="listbox" aria-label="Search results" className="max-h-[min(55dvh,420px)] min-w-0 flex-1 overflow-y-auto p-2">
          {activeWorkspaceId && !fetched && <p role="status" className="px-2 py-1 text-xs text-fg-subtle">Searching projects…</p>}
          {fetched?.error && <button type="button" className="px-2 py-1 text-xs underline" onClick={() => setRetry(value => value + 1)}>Couldn't load projects. Retry</button>}
          {!results.length && (!activeWorkspaceId || fetched) && <p className="p-3 text-sm text-fg-muted">No results found.</p>}
          {results.map((item, position) => <React.Fragment key={item.project?.id ?? item.label}>
            {item.group !== results[position - 1]?.group && <p role="presentation" className="px-2 pb-1 pt-2 text-xs text-fg-subtle">{item.group}</p>}
            <button type="button" role="option" tabIndex={-1} aria-selected={position === index} id={`${listId}-${position}`}
              className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm aria-selected:bg-surface-3"
              onMouseMove={() => setSelected(position)} onClick={() => choose(item)}>
              {item.project ? <FolderOpen className="size-4 shrink-0 text-fg-muted" /> : <ChevronRight className="size-4 shrink-0 text-fg-muted" />}
              <span className="truncate">{item.label}</span>
            </button>
          </React.Fragment>)}
        </div>
        {active?.project && <div className="hidden w-56 shrink-0 border-l border-line p-3 sm:block">
          <ProjectThumbnail project={active.project} className="aspect-video rounded-md border border-line" />
          <p className="mt-3 truncate text-sm font-medium">{active.label}</p>
          <p className="mt-1 text-xs text-fg-subtle">{active.project.isPublished ? "Published" : "Draft"}</p>
          {active.project.description && <p className="mt-2 line-clamp-4 text-xs text-fg-muted">{active.project.description}</p>}
        </div>}
      </div>
      <div className="flex items-center gap-3 border-t border-line px-3 py-2 text-xs text-fg-subtle"><span className="inline-flex items-center gap-0.5"><ArrowUp className="size-3" /><ArrowDown className="size-3" /> Navigate</span><span>Enter to open</span><span className="ml-auto">Esc to close</span></div>
    </DialogContent>
  </Dialog>;
}


export function BuilderConnectors({ open, onClose, restoreFocus, onTool, projectId, workspaceId, initialSupabase = false, initialGoogle, initialGithub, initialResend, initialStripe, initialShopify, googleResult, oauthResult, onSetup, onTryDatabase, onTryShopify }: {
  open: boolean;
  onClose: () => void;
  restoreFocus: () => void;
  onTool: (view: "data" | "auth" | "supabase" | "payments") => void;
  projectId?: string;
  workspaceId?: string | null;
  onSetup?: (prompt: string) => void;
  initialSupabase?: boolean;
  initialGoogle?: boolean;
  initialGithub?: boolean;
  initialResend?: boolean;
  initialStripe?: boolean;
  initialShopify?: boolean;
  googleResult?: string;
  onTryDatabase?: () => void;
  onTryShopify?: () => void;
  oauthResult?: "connected" | "error";
}) {
  return <Dialog open={open} onOpenChange={next => { if (!next) onClose(); }}>
    <DialogContent className="h-[calc(100dvh-2rem)] w-[calc(100%-1.5rem)] max-w-[1200px] grid-rows-[minmax(0,1fr)] gap-0 overflow-hidden rounded-2xl p-0 [&>button]:right-2 [&>button]:top-2"
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}>
      <DialogTitle className="sr-only">Connectors</DialogTitle>
      <DialogDescription className="sr-only">Browse and manage workspace connectors.</DialogDescription>
      {open && <ConnectorCatalog projectId={projectId} workspaceId={workspaceId} initialSupabase={initialSupabase} initialGoogle={initialGoogle} initialGithub={initialGithub} initialResend={initialResend} initialStripe={initialStripe} initialShopify={initialShopify} googleResult={googleResult} oauthResult={oauthResult} onTryDatabase={onTryDatabase} onTryShopify={onTryShopify} onSetup={onSetup ? prompt => { onClose(); onSetup(prompt); } : undefined}
        onTool={view => { onClose(); onTool(view); }} />}
    </DialogContent>
  </Dialog>;
}

export { ConnectorCatalog as BuilderConnectorsPanel };
