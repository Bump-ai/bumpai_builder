"use client";

import * as React from "react";
import { Check, ChevronLeft, ChevronRight, Database, Folder, FolderInput, Info, MessageSquarePlus, Network, Paperclip, Plus, Search, Settings2, X } from "lucide-react";
import { SiResend, SiGithub, SiShopify, SiStripe } from "react-icons/si";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { projectConnectorNames, type ProjectConnectorId } from "@/lib/builder/connectors";
import { authorizeWorkspaceSupabase, getWorkspaceConnectors, getWorkspaceSupabaseOrganizations, listWorkspaceSupabaseProjects } from "@/lib/api/supabase";
import { openSupabaseAuthorization } from "@/lib/supabase-authorization";
import { cn } from "@/lib/utils";
import type { SupabaseProjectOption } from "@/types/supabase";
import { SearchConsoleIcon } from "../connectors/search-console-connection";
import { SupabaseIcon } from "../connectors/supabase-icon";

export type DashboardDatabaseChoice = { kind: "native"; name: string } | { kind: "supabase"; ref: string; name: string };
export type DashboardConnectorTarget = ProjectConnectorId;
export const dashboardConnectorsEvent = "bump:dashboard-connectors";

const dashboardConnectors = [
  { id: 'resend', name: projectConnectorNames.resend, summary: 'Send email from your app.', description: 'Use your Resend account for receipts, notifications and marketing email.' },
  { id: 'shopify', name: projectConnectorNames.shopify, summary: 'Build an e-commerce store.', description: 'Connect Shopify for products, carts and hosted checkout.' },
  { id: 'stripe', name: projectConnectorNames.stripe, summary: 'Set up test and live Checkout.', description: 'Connect Stripe to sell products and subscriptions from your project.' },
  {
    id: "github",
    name: projectConnectorNames.github,
    summary: "Read and manage repositories, issues, and pull requests.",
    description: "Connect a GitHub account so Bump AI can work with repositories, issues, pull requests, and other resources through the GitHub API.",
  },
  {
    id: "google_search_console",
    name: projectConnectorNames.google_search_console,
    summary: "View search performance and manage sitemaps.",
    description: "See which searches bring people to your site, verify site ownership, and submit sitemaps.",
  },
] as const;

export interface DashboardAddOptions {
  workspaceId: string | null;
  connectorIds: ProjectConnectorId[];
  database?: DashboardDatabaseChoice;
  onConnector: (id: ProjectConnectorId) => void;
  onDatabase: (choice: DashboardDatabaseChoice) => void;
  onImport: () => void;
}

type Panel = "root" | "context" | "connectors" | "databases" | "projects";
type Organization = { id: string; name: string };

function Row({ icon, label, arrow, hint, selected, disabled, descriptionId, onHighlight, onClick }: {
  icon: React.ReactNode; label: string; arrow?: boolean; hint?: string; selected?: boolean; disabled?: boolean;
  descriptionId?: string; onHighlight?: () => void; onClick?: () => void;
}) {
  return <button type="button" data-add-row className={cn("flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] font-medium text-fg hover:bg-surface-3 focus-visible:bg-surface-3 focus-visible:outline-2 focus-visible:outline-brand disabled:text-fg-muted disabled:hover:bg-transparent",
    descriptionId && "bg-surface-3")}
    aria-current={selected || undefined} aria-describedby={descriptionId} disabled={disabled} onFocus={onHighlight} onPointerEnter={onHighlight} onClick={onClick}>
    <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center text-fg-muted [&_svg]:size-3.5">{icon}</span>
    <span className="min-w-0 flex-1 truncate">{label}</span>
    {hint && <span className="shrink-0 text-xs font-normal text-fg-subtle">{hint}</span>}
    {selected ? <Check className="size-3.5 text-brand-text" /> : arrow && <ChevronRight className="size-3.5 shrink-0 text-fg-muted" />}
  </button>;
}

export function DashboardConnectorIcon({ connector, large = false }: { connector: DashboardConnectorTarget; large?: boolean }) {
  if (connector === 'shopify') return <SiShopify aria-hidden className="text-[#79ad38]" />;
  if (connector === 'resend') return <SiResend aria-hidden />;
  if (connector === 'stripe') return <SiStripe aria-hidden className="text-[#7865ff]" />;
  if (connector === "google_search_console") return <SearchConsoleIcon className={large ? "size-6 rounded-sm [&_svg]:size-5" : "size-4 rounded-sm [&_svg]:size-3.5"} />;
  if (large) return <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-sm bg-white text-neutral-900"><SiGithub className="size-4" /></span>;
  return <SiGithub aria-hidden="true" />;
}

export function DashboardAddMenu({ workspaceId, connectorIds, database, onConnector, onDatabase, onImport, onAttach, contextRequest, disabled }: DashboardAddOptions & {
  onAttach: () => void; contextRequest: number; disabled?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [panel, setPanel] = React.useState<Panel>("root");
  const [query, setQuery] = React.useState("");
  const [highlighted, setHighlighted] = React.useState<DashboardConnectorTarget>();
  const [org, setOrg] = React.useState<Organization>();
  const [supabase, setSupabase] = React.useState<{ allowed: boolean; canManage: boolean; oauthConfigured: boolean; organizations: Organization[] }>();
  const [projects, setProjects] = React.useState<SupabaseProjectOption[]>();
  const [error, setError] = React.useState("");
  const [authorizing, setAuthorizing] = React.useState(false);
  const [refresh, setRefresh] = React.useState(0);
  const authorization = React.useRef<AbortController>(null);
  const search = React.useRef<HTMLInputElement>(null);
  const contextSeen = React.useRef(contextRequest);
  const connectorInfoId = React.useId();

  function go(next: Panel) {
    setPanel(next);
    setQuery("");
    setHighlighted(undefined);
    setError("");
    requestAnimationFrame(() => search.current?.focus());
  }

  function close() {
    setOpen(false);
    setPanel("root");
    setQuery("");
    setHighlighted(undefined);
    setError("");
    authorization.current?.abort();
    setAuthorizing(false);
  }

  React.useEffect(() => {
    if (contextSeen.current === contextRequest) return;
    contextSeen.current = contextRequest;
    if (!disabled) { go("context"); setOpen(true); }
  }, [contextRequest, disabled]);

  React.useEffect(() => {
    return () => authorization.current?.abort();
  }, [workspaceId]);

  React.useEffect(() => {
    if (!open || !workspaceId) return;
    let active = true;
    if (panel === "databases") {
      setSupabase(undefined);
      void getWorkspaceConnectors(workspaceId).then(async policy => {
        const info = policy.canManage && policy.supabaseEnabled ? await getWorkspaceSupabaseOrganizations(workspaceId)
          : { oauthConfigured: false, organizations: [] };
        if (active) setSupabase({ allowed: policy.supabaseEnabled, canManage: policy.canManage, ...info });
      }).catch(reason => { if (active) setError(reason.message); });
    }
    if (panel === "projects") {
      setProjects(undefined);
      void listWorkspaceSupabaseProjects(workspaceId).then(value => { if (active) setProjects(value.projects); },
        reason => { if (active) setError(reason.message); });
    }
    return () => { active = false; };
  }, [open, workspaceId, panel, refresh]);

  async function authorize() {
    if (!workspaceId || authorizing) return;
    const controller = new AbortController();
    authorization.current = controller;
    setAuthorizing(true);
    setError("");
    try {
      if (await openSupabaseAuthorization(popup => authorizeWorkspaceSupabase(workspaceId, popup), controller.signal)) setRefresh(value => value + 1);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Supabase could not be connected.");
    } finally {
      if (authorization.current === controller) { authorization.current = null; setAuthorizing(false); }
    }
  }

  function manage() {
    close();
    window.dispatchEvent(new Event(dashboardConnectorsEvent));
  }

  const matches = (label: string) => label.toLowerCase().includes(query.trim().toLowerCase());
  const showConnectorInfo = panel === "connectors";
  const matchingConnectors = showConnectorInfo ? dashboardConnectors.filter(connector => matches(connector.name)) : [];
  const connectorInfo = matchingConnectors.find(connector => connector.id === highlighted) ?? matchingConnectors[0];
  const rows = (options: React.ReactElement<React.ComponentProps<typeof Row>>[]) => {
    const visible = options.filter(option => matches(option.props.label));
    return visible.length ? visible : <p className="px-2 py-2 text-xs text-fg-muted">No matches</p>;
  };
  const back: Partial<Record<Panel, Panel>> = { context: "root", connectors: "context", databases: "root", projects: "databases" };
  const searchLabel = panel === "context" ? "Search context…" : panel === "connectors" ? "Search connectors…" : panel === "projects" ? "Search projects…" : "Search…";

  return <Popover open={open} onOpenChange={value => value ? setOpen(true) : close()}>
    <PopoverTrigger asChild>
      <button type="button" aria-label={open ? "Close add menu" : "Open add menu"} disabled={disabled}
        className="grid size-8 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-surface-3 hover:text-fg focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50">
        {open ? <X className="size-4" /> : <Plus className="size-4" />}
      </button>
    </PopoverTrigger>
    <PopoverContent aria-label="Add to your project" side="bottom" align="start" sideOffset={7} collisionPadding={12}
      className={cn("w-[min(258px,calc(100vw-1.5rem))] rounded-xl p-0",
        showConnectorInfo ? "grid items-start gap-1.5 border-0 bg-transparent shadow-none! max-md:max-h-[var(--radix-popover-content-available-height)] max-md:overflow-y-auto" : "overflow-hidden",
        connectorInfo && "md:w-[554px] md:grid-cols-[258px_290px]")}
      onOpenAutoFocus={event => { event.preventDefault(); search.current?.focus(); }}
      onKeyDown={event => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-add-row]:not(:disabled)"));
        if (!buttons.length) return;
        event.preventDefault();
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === "ArrowDown" ? (index + 1) % buttons.length : (index < 1 ? buttons.length - 1 : index - 1);
        buttons[next]?.focus();
      }}>
      <div className={cn(showConnectorInfo && "min-w-0 overflow-hidden rounded-xl border border-line bg-surface-2 shadow-overlay")}>
        <div className="flex h-[38px] items-center gap-2 border-b border-line px-2.5 text-fg-muted">
          {back[panel] ? <button type="button" aria-label="Back" onClick={() => go(back[panel]!)} className="grid size-5 shrink-0 place-items-center rounded hover:bg-surface-3"><ChevronLeft className="size-3.5" /></button> : <Search className="ml-0.5 size-3.5 shrink-0" />}
          <input ref={search} aria-label={searchLabel} placeholder={searchLabel} value={query} onChange={event => { setQuery(event.target.value); setHighlighted(undefined); }}
            onKeyDown={event => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.closest("[role=dialog]")?.querySelector<HTMLButtonElement>("[data-add-row]:not(:disabled)")?.click();
              }
            }} className="h-full w-full min-w-0 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-muted" />
        </div>
        <div className="max-h-[min(300px,50dvh)] overflow-y-auto p-1">
          {panel === "root" && rows([
            <Row key="import" icon={<FolderInput />} label="Import project to Bump AI" onClick={() => { close(); onImport(); }} />,
            <Row key="attach" icon={<Paperclip />} label="Attach" onClick={() => { close(); onAttach(); }} />,
            <Row key="context" icon={<MessageSquarePlus />} label="Add context" hint="@" arrow onClick={() => go("context")} />,
            <Row key="database" icon={<Database />} label="Databases" arrow onClick={() => go("databases")} />,
          ])}
          {panel === "context" && rows([
            <Row key="connectors" icon={<Network />} label="Connectors" arrow onClick={() => go("connectors")} />,
            <Row key="manage" icon={<Settings2 />} label="Manage connectors" onClick={() => manage()} />,
          ])}
          {showConnectorInfo && rows(matchingConnectors.map(connector => <Row key={connector.id}
            icon={<DashboardConnectorIcon connector={connector.id} />} label={connector.name}
            selected={connectorIds.includes(connector.id)}
            descriptionId={connectorInfo?.id === connector.id ? connectorInfoId : undefined}
            onHighlight={() => setHighlighted(connector.id)}
            onClick={() => { onConnector(connector.id); close(); }} />))}
          {panel === "databases" && <>
            <p className="px-2 pt-1.5 pb-0.5 text-xs font-semibold text-fg-muted">Bump AI Database</p>
            {matches("Use Bump AI Database") && <Row icon={<Database />} label="Use Bump AI Database" selected={database?.kind === "native"}
              onClick={() => { onDatabase({ kind: "native", name: "Bump AI Database" }); close(); }} />}
            <div className="my-1 border-t border-line" />
            <p className="px-2 pt-1.5 pb-0.5 text-xs font-semibold text-fg-muted">Supabase</p>
            {!supabase && !error && <p className="px-2 py-2 text-xs text-fg-muted">Loading organizations…</p>}
            {supabase && !supabase.allowed && <Row icon={<Info />} label="Disabled for this workspace" disabled />}
            {supabase?.allowed && !supabase.canManage && <p className="px-2 py-2 text-xs text-fg-muted">A workspace admin can choose a Supabase project.</p>}
            {supabase?.allowed && supabase.canManage && <>
              {supabase.organizations.filter(item => matches(item.name)).map(item => <Row key={item.id} icon={<Folder />} label={item.name} arrow onClick={() => { setOrg(item); go("projects"); }} />)}
              {matches("Add Supabase organization") && <Row icon={<Plus />} label={authorizing ? "Waiting for Supabase…" : "Add Supabase organization"}
                disabled={authorizing || !supabase.oauthConfigured} onClick={() => void authorize()} />}
              {!supabase.oauthConfigured && <p className="px-2 py-1 text-xs text-fg-muted">Supabase authorization is unavailable here.</p>}
            </>}
            {authorizing && <Row icon={<X />} label="Cancel authorization" onClick={() => authorization.current?.abort()} />}
          </>}
          {panel === "projects" && <>
            <p className="px-2 py-1.5 text-xs font-semibold text-fg-muted">{org?.name}</p>
            {!projects && !error && <p className="px-2 py-2 text-xs text-fg-muted">Loading projects…</p>}
            {projects && !projects.some(item => item.organizationId === org?.id) && <p className="px-2 py-2 text-xs text-fg-muted">No projects in this organization.</p>}
            {projects?.filter(item => item.organizationId === org?.id && matches(item.name)).map(item => <Row key={item.id}
              icon={<SupabaseIcon className="size-4 rounded-sm [&_img]:h-3.5" />} label={item.name} hint={item.status === "ACTIVE_HEALTHY" ? undefined : "Unavailable"}
              disabled={item.status !== "ACTIVE_HEALTHY"} selected={database?.kind === "supabase" && database.ref === item.id}
              onClick={() => { onDatabase({ kind: "supabase", name: item.name, ref: item.id }); close(); }} />)}
          </>}
          {error && <p role="alert" className={cn("px-2 py-2 text-xs text-danger-text")}>{error}</p>}
        </div>
      </div>
      {connectorInfo && <aside aria-label="Connector information" className="min-w-0 space-y-2.5 rounded-xl border border-line bg-surface-2 p-3 text-[13px] leading-5 text-fg shadow-overlay">
        <div className="flex items-center gap-2 font-semibold">
          <DashboardConnectorIcon connector={connectorInfo.id} large />
          <span>{connectorInfo.name}</span>
        </div>
        <div id={connectorInfoId} className="space-y-2">
          <p className="font-medium">{connectorInfo.summary}</p>
          <p className="text-fg-muted">{connectorInfo.description}</p>
        </div>
      </aside>}
    </PopoverContent>
  </Popover>;
}
