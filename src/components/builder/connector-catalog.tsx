"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, ChevronRight, Database, Network, Plus, Search, Settings, ShieldCheck, TriangleAlert } from "lucide-react";
import { useWorkspace } from "@/contexts/workspace-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Tooltip } from "@/components/ui/tooltip";
import {
  authorizeSupabase, connectLocalSupabase, connectSupabaseProject, getSupabaseState, listSupabaseProjects,
  getWorkspaceConnectors, setWorkspaceSupabaseEnabled, authorizeWorkspaceSupabase, getWorkspaceSupabaseOrganizations, type WorkspaceConnectors,
} from "@/lib/api/supabase";
import { openSupabaseAuthorization } from "@/lib/supabase-authorization";
import type { SupabaseProjectState, SupabaseProjectsResponse } from "@/types/supabase";
import { SUPABASE_NATIVE_DATABASE_REASON } from "@/lib/supabase-project-policy";
import { SearchConsoleConnection, SearchConsoleIcon, connectorBase, workspaceSearchConsoleBase } from "./connectors/search-console-connection";
import { ShopifyIcon } from './connectors/shopify-connection';
import { shopifyChanged, shopifyWorkspacePath } from '@/lib/builder/shopify';
import { PaymentConnectorDetails, StripeConnectorDetails, StripeIcon } from "./connectors/stripe-connection";
import { stripeChanged, stripeWorkspacePath } from "@/lib/builder/stripe-payments";
import { SupabaseIcon } from "./connectors/supabase-icon";
import { apiClient } from "@/lib/api/client";
import type { ConnectorState } from "@/lib/builder/connectors";
import { cn } from "@/lib/utils";
import { AgentPermissionsDialog } from './connectors/agent-permissions-dialog';
import { ResendConnection, ResendIcon } from './connectors/resend-connection';
import { resendBase, resendChanged, type ResendState } from '@/lib/builder/resend';
import { GitHubApiConnection } from './connectors/github-api-connection';
import { GitHubIcon } from './connectors/github-git-settings';

const connectors = [
  { id: 'resend', name: 'Resend', description: 'Send transactional and marketing emails from your application.' },
  { id: 'shopify', name: 'Shopify', description: 'Build an e-commerce store' },
  { id: "stripe", name: "Stripe", description: "Set up payments" },
  { id: 'github', name: 'GitHub API', description: 'Repositories, issues and pull requests.' },
  { id: "google_search_console", name: "Google Search Console", description: "Search reports, site verification and sitemaps." },
  { id: "database", name: "Bump AI Database", description: "Managed PostgreSQL for your app’s data." },
  { id: "supabase", name: "Supabase", description: "Connect an external Supabase project." },
] as const;
const tabs = ["Home", "All connectors", "Enabled"] as const;
const docs = "https://supabase.com/docs";

type Connector = (typeof connectors)[number]["id"];

function ConnectorIcon({ connector, active }: { connector: Connector; active?: boolean }) {
  if (connector === 'resend') return <ResendIcon />;
  if (connector === 'shopify') return <ShopifyIcon active={active} />;
  if (connector === 'stripe') return <StripeIcon active={active} />;
  if (connector === 'github') return <GitHubIcon />;
  if (connector === "google_search_console") return <SearchConsoleIcon active={active} />;
  if (connector === "supabase") return <SupabaseIcon active={active} />;
  return <span aria-hidden="true" className="relative grid size-9 shrink-0 place-items-center rounded-lg bg-brand/20 text-brand-text">
    <Database className="size-5" />
    {active && <span className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border border-surface-1 bg-emerald-500" />}
  </span>;
}

const adminBadge = <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10px] font-medium text-fg-muted">Admin</span>;

export function ConnectorCatalog({ embedded = false, projectId, workspaceId, initialSupabase = false, initialGoogle = false, initialGithub = false, initialResend = false, resendSetup, initialStripe = false, initialShopify = false, googleResult, oauthResult, onTool, onSetup, onTryDatabase, onTryShopify }: {
  onSetup?: (prompt: string) => void;
  embedded?: boolean;
  projectId?: string;
  workspaceId?: string | null;
  initialSupabase?: boolean;
  initialGoogle?: boolean;
  initialGithub?: boolean;
  initialResend?: boolean;
  resendSetup?: Pick<React.ComponentProps<typeof ResendConnection>, 'create' | 'initialAccountId' | 'direct' | 'onClose' | 'onConnected'>;
  initialStripe?: boolean;
  initialShopify?: boolean;
  googleResult?: string;
  onTryDatabase?: () => void;
  onTryShopify?: () => void;
  oauthResult?: "connected" | "error";
  onTool: (view: "data" | "auth" | "supabase" | "payments") => void;
}) {
  const { activeWorkspaceId } = useWorkspace();
  const id = workspaceId ?? activeWorkspaceId;
  const [resendEnabled, setResendEnabled] = useState(false);
  useEffect(() => {
    const target = projectId || id;
    if (!target) return;
    const controller = new AbortController();
    setResendEnabled(false);
    const load = () => { void apiClient.get<ResendState>(resendBase(target, !!projectId), { signal: controller.signal })
      .then(s => { if (!controller.signal.aborted) setResendEnabled(s.connections.some(c => !c.reconnect)); }, () => {}); };
    load(); window.addEventListener(resendChanged, load);
    return () => { controller.abort(); window.removeEventListener(resendChanged, load); };
  }, [projectId, id]);
  const [stripeEnabled, setStripeEnabled] = useState(false);
  const [shopifyEnabled, setShopifyEnabled] = useState(false);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const load = () => { void apiClient.get<{ enabled: boolean; configured?: boolean }>(shopifyWorkspacePath(id), { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setShopifyEnabled(value.enabled && value.configured !== false); }, () => {}); };
    load(); window.addEventListener(shopifyChanged, load);
    return () => { controller.abort(); window.removeEventListener(shopifyChanged, load); };
  }, [id]);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const load = () => { void apiClient.get<{ enabled: boolean }>(stripeWorkspacePath(id), { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setStripeEnabled(value.enabled); }, () => {}); };
    load(); window.addEventListener(stripeChanged, load);
    return () => { controller.abort(); window.removeEventListener(stripeChanged, load); };
  }, [id]);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [githubEnabled, setGithubEnabled] = useState(false);
  useEffect(() => {
    if (!id) return;
    let current = true;
    setGithubEnabled(false);
    void apiClient.get<{ accounts: { enabled: boolean }[] }>(`/api/integrations/github/api/accounts?workspaceId=${id}`).then(state => { if (current) setGithubEnabled(state.accounts.some(a => a.enabled)); }, () => {});
    return () => { current = false; };
  }, [id]);
  useEffect(() => {
    if (!projectId && !id) return;
    let current = true;
    setGoogleEnabled(false);
    const load = () => { void apiClient.get<ConnectorState>((projectId ? connectorBase(projectId) : workspaceSearchConsoleBase(id!)) + "/connectors").then(state => { if (current) setGoogleEnabled(state.connections.some(item => item.enabled)); }, () => {}); };
    load(); window.addEventListener("bump:search-connector-changed", load);
    return () => { current = false; window.removeEventListener("bump:search-connector-changed", load); };
  }, [projectId, id]);
  const [policy, setPolicy] = useState<WorkspaceConnectors>();
  const [workspaceSupabase, setWorkspaceSupabase] = useState<{ oauthConfigured: boolean; organizations: SupabaseProjectsResponse['organizations'] }>();
  const [project, setProject] = useState<SupabaseProjectState>();
  const [detail, setDetail] = useState<Connector | null>(initialResend ? 'resend' : initialShopify ? "shopify" : initialStripe ? "stripe" : initialGoogle ? "google_search_console" : initialSupabase ? "supabase" : initialGithub ? "github" : null);
  const [tab, setTab] = useState<(typeof tabs)[number]>(embedded ? "All connectors" : "Home");
  const [permissions, setPermissions] = useState(false);
  const [query, setQuery] = useState("");
  const [showIntro, setShowIntro] = useState(true);
  const [chooser, setChooser] = useState<"organizations" | "manage" | "projects" | null>(null);
  const [choices, setChoices] = useState<SupabaseProjectsResponse>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const popupCleanup = useRef<() => void>(undefined);
  const workspaceSupabaseBase = id ? '/api/workspaces/' + encodeURIComponent(id) + '/supabase' : undefined;

  useEffect(() => {
    setWorkspaceSupabase(undefined);
    if (projectId || detail !== 'supabase' || !workspaceSupabaseBase || !policy?.canManage || !policy.supabaseEnabled) return;
    let current = true;
    void getWorkspaceSupabaseOrganizations(id!).then(value => { if (current) setWorkspaceSupabase(value); }, reason => { if (current) setError(reason.message); });
    return () => { current = false; };
  }, [projectId, detail, workspaceSupabaseBase, policy?.canManage, policy?.supabaseEnabled]);

  useEffect(() => {
    let current = true;
    setProject(undefined);
    setPolicy(undefined);
    setChooser(null);
    setChoices(undefined);
    setError(oauthResult === "error" ? "Supabase authorization did not complete. Try connecting again." : "");
    setNotice("");
    setBusy(false);
    if (id) void getWorkspaceConnectors(id).then(value => { if (current) setPolicy(value); })
      .catch(reason => { if (current) setError(reason.message); });
    if (projectId) void getSupabaseState(projectId).then(value => {
      if (!current) return;
      setProject(value);
      if (oauthResult !== "connected" || !value.accountConnected || value.nativeDatabase || value.workspaceEnabled === false) return;
      setNotice("Connection successful. Use Supabase to choose a project.");
    })
      .catch(reason => { if (current) setError(reason.message); });
    return () => { current = false; popupCleanup.current?.(); };
  }, [id, projectId, oauthResult]);

  async function loadChoices(id: string) {
    const next = await listSupabaseProjects(id);
    setChoices(next);
    return next;
  }

  async function useSupabase(manage = false) {
    if (!projectId) { if (manage) setChooser('manage'); else onTool('supabase'); return; }
    setError("");
    setChooser(manage ? "manage" : project?.accountConnected ? "projects" : "organizations");
    if (!project?.accountConnected) return;
    setBusy(true);
    try { await loadChoices(projectId); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }

  async function authorize() {
    if (!projectId && !workspaceSupabaseBase) return;
    const controller = new AbortController();
    popupCleanup.current = () => controller.abort();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const completed = await openSupabaseAuthorization(
        popup => projectId ? authorizeSupabase(projectId, popup) : authorizeWorkspaceSupabase(id!, popup),
        controller.signal,
      );
      if (!completed || controller.signal.aborted) return;
      if (projectId) {
        setProject(await getSupabaseState(projectId));
        if (chooser === "organizations" || chooser === "manage") await loadChoices(projectId);
      } else {
        setWorkspaceSupabase(await getWorkspaceSupabaseOrganizations(id!));
        if (id) setPolicy(await getWorkspaceConnectors(id));
      }
      setNotice(!projectId || chooser === "manage" ? "Supabase organization linked." : "Connection successful. Choose a Supabase project to finish setup.");
    } catch (reason) {
      if (!controller.signal.aborted) setError((reason as Error).message);
    } finally {
      popupCleanup.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function connect(ref: string) {
    if (!projectId) return;
    setBusy(true);
    setError("");
    try {
      setProject(await (ref === "local" ? connectLocalSupabase(projectId) : connectSupabaseProject(projectId, ref)));
      setChooser(null);
      setNotice("Supabase project connected.");
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }

  async function toggleWorkspace() {
    if (!id || !policy?.canManage || !policy.hasPaidPlan || busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await setWorkspaceSupabaseEnabled(id, !policy.supabaseEnabled);
      setPolicy(next);
      setProject(current => current && { ...current, workspaceEnabled: next.supabaseEnabled });
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }

  const allowed = policy?.supabaseEnabled !== false && project?.workspaceEnabled !== false;
  const connected = Boolean(project?.connection);
  const needsReconnect = project?.status === "reauthorize";
  const enabled = allowed && Boolean(connected || project?.accountConnected || policy?.supabaseLinked);
  const nativeActive = Boolean(project?.nativeDatabase);
  const databaseStatus = nativeActive ? "In use" : connected ? "Not in use" : "Built in";
  const connectorEnabled = { resend: resendEnabled, stripe: stripeEnabled, shopify: shopifyEnabled, github: githubEnabled, google_search_console: googleEnabled, database: !projectId || nativeActive, supabase: enabled };
  const enabledCount = connectors.filter(item => connectorEnabled[item.id]).length;
  const status = !allowed ? "Disabled" : projectId && !project ? "Checking connection…" :
    connected && needsReconnect ? "Reconnect required" : connected ? "Connected" : enabled ? "Enabled for workspace" : "Available";
  const canUse = allowed && (!projectId || Boolean(project?.canManage && !nativeActive));
  const canAuthorize = canUse && Boolean(projectId ? project?.canAuthorizeAccount && project.oauthConfigured : policy?.canManage && workspaceSupabase?.oauthConfigured);
  const organizations = projectId ? choices?.organizations : workspaceSupabase?.organizations;
  const visible = connectors.filter(item =>
    (tab !== "Enabled" || connectorEnabled[item.id]) &&
    `${item.name} ${item.description}`.toLowerCase().includes(query.trim().toLowerCase()));
  const selected = connectors.find(item => item.id === detail);
  const settingsHref = "/settings/connectors?admin=all" + (id ? "&workspace=" + encodeURIComponent(id) : "");
  const pickingProject = chooser === "projects";
  const cancelAuthorization = busy && popupCleanup.current && <Button variant="ghost" size="sm" onClick={() => { popupCleanup.current?.(); setBusy(false); }}>Cancel authorization</Button>;

  return <div className={cn("flex min-h-0 flex-col", !embedded && "sm:flex-row")}>
    <nav aria-label="Connector navigation" className={cn("flex shrink-0 flex-col gap-2 border-b border-line bg-surface-1 p-2",
      !embedded && "sm:w-[220px] sm:border-b-0 sm:border-r")}>
      <div className={cn("flex gap-1", !embedded && "sm:flex-col")}>
        {tabs.map(item => <button key={item} type="button" aria-pressed={tab === item}
          onClick={() => { setDetail(null); setChooser(null); setTab(item); setQuery(""); }}
          className="flex h-8 items-center justify-between gap-3 rounded-lg px-3 text-left text-sm font-medium text-fg-muted hover:bg-surface-3 aria-pressed:bg-surface-3 aria-pressed:text-fg">
          {item}{item === "Enabled" && <span className="text-xs text-fg-muted">{enabledCount}</span>}
        </button>)}
      </div>
      <Button asChild variant="secondary" size="sm" className="mt-auto w-full">
        {policy?.canManage ? <Link href={settingsHref}><Settings /> Admin settings</Link> : <span aria-disabled="true"><Settings /> Admin settings</span>}
      </Button>
    </nav>
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className={cn("flex min-h-12 flex-wrap items-center gap-2 border-b border-line px-5 py-2 text-sm", !embedded && "pr-14")}>
        <Network aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
        {selected ? <>
          <button type="button" className="text-fg-muted hover:text-fg" onClick={() => { setDetail(null); setChooser(null); }}>Connectors</button>
          <span aria-hidden="true" className="text-fg-muted">/</span>
          <h2 className="font-semibold">{selected.name}</h2>
          {selected.id !== 'resend' && policy?.canManage && <Link className="text-xs text-fg-muted hover:underline" href={settingsHref.replace('admin=all', 'admin=' + selected.id)}>Manage connector</Link>}
        </> : <h2 className="font-semibold">Connectors</h2>}
        <label className="ml-auto flex h-8 min-w-32 items-center gap-2 rounded-full border border-line px-3 sm:w-[min(45%,24rem)]">
          <Search aria-hidden className="size-3.5 shrink-0 text-fg-muted" /><input type="search" aria-label="Search connectors" placeholder="Find a connector" value={query} onChange={event => { setQuery(event.target.value); setDetail(null); setTab("All connectors"); }} className="w-full bg-transparent outline-none" />
        </label>
      </header>
      <div className="min-h-0 flex-1 overflow-auto px-4 py-4 sm:px-6">
        {!chooser && error && <p role="alert" className="mb-3 rounded-lg border border-line p-3 text-sm text-fg">{error}</p>}
        {!chooser && notice && <p role="status" className="mb-3 text-sm text-fg-muted">{notice}</p>}
        {!selected ? <>
          {showIntro && tab === "Home" && !query.trim() && <section className="mb-5 flex min-h-52 flex-col items-center justify-center border-b border-line bg-gradient-to-b from-brand/5 to-transparent px-4 py-8 text-center">
            <Network aria-hidden="true" className="mb-3 size-6 text-brand-text" />
            <h3 className="text-xl font-semibold tracking-tight">Build from what you already use</h3>
            <p className="mt-2 max-w-md text-sm text-fg-muted">Connect services your app needs. Manage databases and Google Search Console, then ask the agent to use the available tools.</p>
            <div className="mt-3 flex gap-2">
              <Button asChild size="sm" variant="outline"><Link href="/docs" target="_blank" rel="noreferrer">View the docs <ArrowUpRight /></Link></Button>
              <Button size="sm" variant="secondary" onClick={() => setShowIntro(false)}>Got it</Button>
            </div>
          </section>}
          <h3 className="mb-2 text-xs font-medium text-fg-muted">Available connectors</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {visible.map(item => <button key={item.id} type="button" onClick={() => setDetail(item.id)}
              className="flex min-h-14 items-center gap-3 rounded-xl border border-line bg-surface-1 px-2.5 py-2 text-left hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
              <ConnectorIcon connector={item.id} active={connectorEnabled[item.id]} />
              <span className="min-w-0"><span className="block text-sm font-semibold">{item.name}</span>
                <span className="block text-xs text-fg-muted">{item.description}</span></span>
            </button>)}
          </div>
          {!visible.length && <p className="py-4 text-sm text-fg-muted">No connectors match your search.</p>}
          <Button variant="ghost" size="sm" className="mt-4" onClick={() => onTool("auth")}><ShieldCheck /> Open project authentication</Button>
        </> : detail === "resend" ? projectId || id ? <ResendConnection {...resendSetup} key={projectId || id} projectId={projectId} workspaceId={id ?? undefined} /> : <p>Select a workspace to connect Resend.</p> : detail === "shopify" ? id ? <PaymentConnectorDetails key={id} provider="Shopify" workspaceId={id} projectId={projectId} onSetup={onSetup} onTry={onTryShopify} onChange={setShopifyEnabled} /> : <p>Select a workspace to manage Shopify.</p> : detail === "stripe" ? id ? <StripeConnectorDetails key={id} workspaceId={id} projectId={projectId} onSetup={onSetup} onOpenPayments={() => onTool("payments")} onChange={setStripeEnabled} /> : <p>Select a workspace to manage Stripe.</p> : detail === 'github' ? id ? <GitHubApiConnection workspaceId={id} projectId={projectId} onChange={setGithubEnabled} /> : <p>Select a workspace to connect GitHub.</p> : detail === "google_search_console" ? projectId || id ? <SearchConsoleConnection key={projectId ?? id} projectId={projectId} workspaceId={id ?? undefined} onSetup={onSetup} oauthResult={googleResult} /> : <p className="text-sm text-fg-muted">Select a workspace to manage connections.</p> : <>
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-1 px-3 py-2.5">
            <ConnectorIcon connector={selected.id} active={connectorEnabled[selected.id]} />
            <div className="min-w-36 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">{selected.name}
                <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium", connectorEnabled[selected.id] ? "bg-emerald-500/10 text-emerald-400" : "bg-surface-3 text-fg-muted")}>
                  {selected.id === "database" ? databaseStatus : status}
                </span>
              </div>
              <p className="text-xs text-fg-muted">{selected.description}</p>
            </div>
            {detail === "supabase" && policy?.canManage && (policy.hasPaidPlan ?
              <Button variant="secondary" size="sm" disabled={busy} onClick={toggleWorkspace}>
                {policy.supabaseEnabled ? "Disable for workspace" : "Enable for workspace"}
              </Button> :
              <Button asChild variant="secondary" size="sm"><Link href={settingsHref}>Workspace settings</Link></Button>)}
          </div>
          {detail === "database" ? <>
            <section className="flex flex-wrap items-center justify-between gap-3 py-7">
              <div><h3 className="font-semibold">Overview</h3><p className="mt-1 text-sm text-fg-muted">{connected ? "This project uses its connected Supabase database." : "Managed PostgreSQL for persistent data, with table editing, SQL, and row-level access rules."}</p></div>
              {!connected && <Button size="sm" onClick={projectId ? () => onTool("data") : onTryDatabase}>{projectId ? "Open database" : "Try Bump AI Database"}</Button>}
            </section>
            <section className="space-y-3"><h3 className="font-semibold">Manage</h3><div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-4"><div><h4 className="text-sm font-semibold">Agent permissions</h4><p className="mt-1 text-sm text-fg-muted">Choose which actions need your approval.</p></div><Button size="sm" variant="outline" disabled={!id} onClick={() => setPermissions(true)}>Open <ChevronRight /></Button></div></section>
            <section className="py-8"><h3 className="font-semibold">Database</h3><ul className="mt-3 list-disc space-y-2 pl-4 text-sm text-fg-muted"><li>Describe the data your app needs and the Builder can create the tables and access rules.</li><li>Review and edit records in the project’s Database panel.</li></ul></section>
            <section className="border-t border-line py-6"><h3 className="font-semibold">Details</h3><p className="mt-2 text-sm text-fg-muted">Created by Bump AI · <Link href="/docs" className="underline">Documentation</Link></p></section>
          </> : <>
            <section className="flex flex-wrap items-center justify-between gap-3 pt-7">
              <div className="min-w-0 flex-1 basis-64"><h3 className="font-semibold">Overview</h3>
                <p className="mt-1 text-sm text-fg-muted">{!allowed ? "A workspace admin must enable Supabase before it can be used."
                  : needsReconnect && !project?.nativeDatabase ? "Reconnect the Supabase project to restore management access."
                  : project?.connection ? "Connected to " + project.connection.projectName + "."
                  : "Use your Supabase database and authentication in this project."}</p>
              </div>
              {project?.nativeDatabase ? <Tooltip label={SUPABASE_NATIVE_DATABASE_REASON}>
                <Button type="button" size="sm" aria-disabled="true" className="cursor-not-allowed opacity-50 hover:bg-brand">Use Supabase</Button>
              </Tooltip> : project?.connection && !needsReconnect ? <Button asChild size="sm">
                <a href={project.connection.dashboardUrl} target="_blank" rel="noreferrer">
                  {project.connection.projectRef === "local" ? "Open development inbox" : "Open Supabase dashboard"} <ArrowUpRight />
                </a>
              </Button> : <Button size="sm" disabled={!canUse || busy || (!projectId && !enabled)} onClick={() => useSupabase()}>
                {needsReconnect ? "Reconnect Supabase" : "Use Supabase"}
              </Button>}
            </section>
            <section className="flex flex-wrap items-center justify-between gap-3 pt-7">
              <div className="min-w-0 flex-1 basis-64"><h3 className="flex items-center gap-2 font-semibold">Organizations {adminBadge}</h3>
                <p className="mt-1 text-sm text-fg-muted">Supabase organizations linked by a workspace admin are available to eligible projects.</p>
                {project && !project.oauthConfigured && !project.localAvailable && <p className="mt-1 text-xs text-fg-muted">Hosted authorization is unavailable on this deployment.</p>}
              </div>
              {(project?.accountConnected || !projectId && workspaceSupabase?.organizations.length) ? <Button size="sm" variant="secondary" disabled={!canUse || busy} onClick={() => useSupabase(true)}>Manage connected organizations</Button>
                : <Button size="sm" variant="secondary" disabled={!canAuthorize || busy} onClick={authorize}>Connect Supabase</Button>}
              {!chooser && cancelAuthorization}
            </section>
            <section className="py-8">
              <h3 className="text-sm font-semibold">Key features unlocked by Supabase integration</h3>
              <ul className="mt-3 list-disc space-y-2 pl-4 text-sm text-fg-muted">
                <li><strong className="text-fg">Database (PostgreSQL).</strong> Store and query app data, manage tables, and review access policies.</li>
                <li><strong className="text-fg">User Authentication.</strong> Manage app sign-ups, sign-ins, and user access.</li>
              </ul>
            </section>
            <section className="border-t border-line py-6">
              <h3 className="mb-2 font-semibold">Details</h3>
              <dl className="flex flex-wrap gap-x-8 gap-y-2 text-xs">
                <div><dt className="text-fg-muted">Provider</dt><dd className="mt-1 font-medium">Supabase</dd></div>
                <div><dt className="text-fg-muted">Docs</dt><dd className="mt-1"><a href={docs} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium hover:underline">Supabase documentation <ArrowUpRight className="size-3.5" /></a></dd></div>
              </dl>
            </section>
          </>}
        </>}
      </div>
    </div>
    <Dialog open={Boolean(chooser)} onOpenChange={open => { if (!open) setChooser(null); }}>
      <DialogContent className="w-[calc(100%-1.5rem)] max-w-2xl gap-0 overflow-hidden rounded-2xl p-0">
        <div className="border-b border-line p-6 pr-14">
          <DialogTitle className="flex flex-wrap items-center gap-2 text-base">
            {pickingProject ? "Connect project" : "Linked Supabase organizations"} {!pickingProject && adminBadge}
          </DialogTitle>
          <DialogDescription className="mt-1">{pickingProject ? "Select a project from one of your connected Supabase organizations." :
            "Organizations linked by a workspace admin are available to eligible projects."}</DialogDescription>
        </div>
        <div className="max-h-[48dvh] overflow-auto px-6 py-5">
          {error && <p role="alert" className="mb-3 text-sm text-fg">{error}</p>}
          {notice && <p role="status" className="mb-3 text-sm text-fg-muted">{notice}</p>}
          {pickingProject ? <div className="space-y-5">
            {choices?.organizations.map(org => <section key={org.id} className="space-y-2">
              <h4 className="text-xs font-medium text-fg-muted">{org.name}</h4>
              {choices.projects.filter(item => item.organizationId === org.id).map(item => {
                const healthy = item.status === "ACTIVE_HEALTHY";
                return <div key={item.id} className="flex items-center justify-between gap-3 text-sm">
                  <div><span className="flex items-center gap-1.5 font-medium">{item.name}
                    {!healthy && <TriangleAlert aria-hidden="true" className="size-3.5 text-amber-400" />}</span>
                    <p className="text-xs text-fg-muted">{healthy ? item.region : "Unhealthy Supabase project"}</p></div>
                  <Button size="sm" variant="secondary" aria-label={"Connect " + item.name}
                    disabled={busy || !canUse || !healthy ||
                      Boolean(project?.connection && (!needsReconnect || project.connection.projectRef !== item.id))}
                    onClick={() => connect(item.id)}>Connect</Button>
                </div>;
              })}
              <div className="flex justify-end">
                <Button asChild size="sm" variant="secondary"><a href={"https://supabase.com/dashboard/new/" + encodeURIComponent(org.id)} target="_blank" rel="noreferrer">Create Project <ArrowUpRight /></a></Button>
              </div>
            </section>)}
            {!choices?.organizations.length && <p className="text-sm text-fg-muted">{busy ? "Loading projects…" : "No Supabase organizations are available."}</p>}
          </div> : <div className="grid min-h-32 gap-5 sm:grid-cols-2">
            <div className="space-y-3">
              <p className="text-xs text-fg-muted">Workspace</p>
              {policy?.name && <div className="flex items-center gap-2 text-sm font-semibold">
                <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-lg bg-brand text-xs text-brand-fg">{policy.name.charAt(0).toUpperCase()}</span>{policy.name}
              </div>}
            </div>
            <div className="space-y-3">
              <p className="text-xs text-fg-muted">Supabase Organizations</p>
              {organizations?.length ? organizations.map(org => <div key={org.id} className="flex items-center gap-2 text-sm font-semibold">
                <SupabaseIcon className="size-7 [&_img]:h-4" />{org.name}
              </div>) : <p className="text-sm text-fg-muted">{busy ? "Loading organizations…" : "No Supabase organizations are linked."}</p>}
              <Button variant="secondary" size="sm" className="w-full" disabled={!canAuthorize || busy} onClick={authorize}>
                <Plus /> {project?.accountConnected || organizations?.length ? "Add organization" : "Connect Supabase"}
              </Button>
              {cancelAuthorization}
            </div>
          </div>}
        </div>
        {(chooser !== "manage" || (project?.localAvailable && !project.connection)) && <div className="flex flex-wrap items-center gap-2 border-t border-line px-6 py-4">
          {pickingProject && <Button variant="outline" size="sm" onClick={() => setChooser("organizations")}>Back</Button>}
          {project?.localAvailable && !project.connection && <Button variant="outline" size="sm" disabled={!canUse || busy} onClick={() => connect("local")}>Use local Supabase</Button>}
          {chooser === "organizations" && <Button size="sm" className="ml-auto" disabled={!canUse || !choices?.organizations.length || busy}
            onClick={() => setChooser("projects")}>Continue</Button>}
        </div>}
      </DialogContent>
    </Dialog>
    {id && <AgentPermissionsDialog key={id} workspaceId={id} open={permissions} onClose={() => setPermissions(false)} />}
  </div>;
}
