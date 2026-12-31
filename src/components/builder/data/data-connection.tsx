"use client";

import * as React from "react";
import { Check, Database, ExternalLink, RefreshCw } from "lucide-react";
import type { SupabaseProjectState, SupabaseProjectsResponse } from "@/types/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { authorizeSupabase, ensureLocalSupabaseConnection, connectSupabaseProject, getSupabaseState, listSupabaseProjects } from "@/lib/api/supabase";
import { backendSetupPreferenceKey } from "@/hooks/use-backend-setup-preference";
import { SUPABASE_NATIVE_DATABASE_REASON } from "@/lib/supabase-project-policy";
import { cn } from "@/lib/utils";
import { DataSelect } from "./data-forms";

/** Data setup returns to Data and does not queue an authentication build. */
export async function authorizeDataConnection(projectId: string) {
  const { authorizationUrl } = await authorizeSupabase(projectId);
  if (new URL(authorizationUrl).protocol !== "https:") throw new Error("Supabase returned an invalid authorization address.");
  try {
    window.sessionStorage.setItem(backendSetupPreferenceKey(projectId, "data"), "on");
    window.sessionStorage.setItem(`bump_supabase_data_return:${projectId}`, String(Date.now()));
  } catch { /* Supabase can still connect when browser storage is unavailable. */ }
  window.location.assign(authorizationUrl);
}

export function DataConnection({ projectId, state: initialState, onConnected, onOpenConnection, initialBuild = false, onContinueWithoutDatabase }: {
  projectId: string;
  state: SupabaseProjectState;
  onConnected: (state: SupabaseProjectState) => void;
  onOpenConnection: () => void;
  initialBuild?: boolean;
  onContinueWithoutDatabase?: () => void;
}) {
  const [state, setState] = React.useState(initialState);
  const [projects, setProjects] = React.useState<SupabaseProjectsResponse | null>(null);
  const [selectedProject, setSelectedProject] = React.useState("");
  const [search, setSearch] = React.useState("");
  const [organization, setOrganization] = React.useState("all");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const mountedRef = React.useRef(false);
  const requestRef = React.useRef(0);
  const busyRef = React.useRef<string | null>(null);
  const id = React.useId();

  React.useEffect(() => { setState(initialState); }, [initialState]);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; requestRef.current += 1; };
  }, []);

  const loadProjects = React.useCallback(async () => {
    if (busyRef.current) return;
    const request = ++requestRef.current;
    setBusy("projects");
    setError(null);
    try {
      const next = await listSupabaseProjects(projectId);
      if (mountedRef.current && requestRef.current === request) setProjects(next);
    } catch (reason) {
      if (mountedRef.current && requestRef.current === request) setError(reason instanceof Error ? reason.message : "Supabase projects could not be loaded. Please try again.");
    } finally {
      if (mountedRef.current && requestRef.current === request) setBusy(null);
    }
  }, [projectId]);

  React.useEffect(() => {
    if (!state.nativeDatabase && state.accountConnected && state.canManage && !state.connection && !state.localAvailable && state.status !== "reauthorize") void loadProjects();
  }, [state.nativeDatabase, state.accountConnected, state.canManage, state.connection, state.localAvailable, state.status, loadProjects]);

  // This view is mounted only after the creator enters setup. Available local
  // Supabase is the default; no extra database-choice action is needed.
  const onConnectedRef = React.useRef(onConnected);
  React.useEffect(() => { onConnectedRef.current = onConnected; }, [onConnected]);
  React.useEffect(() => {
    if (state.nativeDatabase || state.connection || !state.localAvailable || !state.canManage) return;
    let cancelled = false;
    setBusy("local");
    void ensureLocalSupabaseConnection(projectId, state).then((next) => {
      if (!cancelled) { setState(next); onConnectedRef.current(next); }
    }).catch((reason: unknown) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : "Local Supabase could not be connected. Refresh to try again.");
    }).finally(() => { if (!cancelled) setBusy(null); });
    return () => { cancelled = true; };
  }, [projectId, state]);

  const run = async (name: string, action: () => Promise<void>) => {
    if (busyRef.current || busy) return;
    busyRef.current = name;
    requestRef.current += 1;
    setBusy(name);
    setError(null);
    try { await action(); }
    catch (reason) { if (mountedRef.current) setError(reason instanceof Error ? reason.message : "Supabase could not be connected. Please try again."); }
    finally { busyRef.current = null; if (mountedRef.current) setBusy(null); }
  };

  const refresh = () => run("refresh", async () => {
    const next = await ensureLocalSupabaseConnection(projectId, await getSupabaseState(projectId));
    if (!mountedRef.current) return;
    setState(next);
    if (next.connection && next.status === "connected") onConnected(next);
    else if (!next.nativeDatabase && next.accountConnected && next.canManage && next.status !== "reauthorize") {
      const available = await listSupabaseProjects(projectId);
      if (mountedRef.current) setProjects(available);
    }
  });

  if (state.nativeDatabase) return <p className="text-sm text-fg-muted">{SUPABASE_NATIVE_DATABASE_REASON}</p>;

  const filtered = projects?.projects.filter((project) =>
    (organization === "all" || project.organizationId === organization) &&
    `${project.name} ${project.organizationName}`.toLowerCase().includes(search.toLowerCase()),
  ) ?? [];
  const isLocalConnection = state.connection?.projectRef === "local";
  const isConnected = Boolean(state.connection && state.status === "connected");
  const needsAuthorization = (!state.localAvailable || Boolean(state.connection)) && !isLocalConnection && (state.status === "reauthorize" || Boolean(state.connection) || !state.accountConnected);
  const canChooseProject = !state.connection && !state.localAvailable && state.accountConnected && state.status !== "reauthorize";

  return (
    <div className="flex min-w-0 max-w-4xl flex-col gap-5">
      <div className="rounded-lg border border-line bg-surface-1 p-5">
        <div className="flex items-center gap-2 text-base font-semibold text-fg"><Database className="size-5 shrink-0 text-fg-muted" />{isConnected ? "Database connected" : state.status === "reauthorize" ? "Reconnect Supabase" : state.status === "unavailable" ? "Connection unavailable" : "Connect Supabase"}</div>
        <p className="mt-2 text-sm leading-relaxed text-fg-muted">{isConnected ? `Your database connection to ${state.connection!.projectName} is ready. ${initialBuild ? "Bump will set up your app's data as it builds." : "Use Data setup to connect your app’s features."}` : state.status === "reauthorize" ? "Renew Supabase authorization to continue managing this app's data." : state.status === "unavailable" ? "The database connection could not be checked. Refresh its status to try again." : "Connect a Supabase project to store your app's records. Bump will handle the setup based on what your app does."}</p>
        <p className="mt-2 text-xs leading-relaxed text-fg-subtle">{isLocalConnection ? "This database runs in your local development environment." : !state.connection && state.localAvailable ? "Bump connects the available local database automatically." : "Your Supabase organization owns the project. Existing data stays in Supabase, and Supabase bills for its services separately."}</p>
      </div>

      {error && <p role="alert" className="break-words rounded-md border border-line bg-surface-1 p-3 text-sm text-danger-text">{error}</p>}
      {!state.canManage ? <p className="text-sm leading-relaxed text-fg-muted">Ask a project owner or workspace admin to connect a database for this app.</p> : <>
        {needsAuthorization && <div className="space-y-2">
          <Button disabled={Boolean(busy) || !state.oauthConfigured || !state.canAuthorizeAccount} loading={busy === "authorize"} onClick={() => void run("authorize", () => authorizeDataConnection(projectId))}>{state.accountConnected || state.connection ? "Reconnect Supabase" : "Authorize Supabase"}</Button>
          {!state.canAuthorizeAccount ? <p className="text-xs text-fg-muted">A workspace owner or admin must authorize the Supabase account.</p> : !state.oauthConfigured ? <p className="text-xs text-fg-muted">Supabase authorization is not configured for this Bump environment.</p> : <p className="text-xs text-fg-muted">{isConnected ? "Reconnect if your Supabase account needs to approve database access." : "You'll return here after approving access in Supabase."}</p>}
        </div>}

        {!state.connection && state.localAvailable && busy === "local" && <p role="status" className="flex items-center gap-2 text-sm text-fg-muted"><Spinner />Connecting local Supabase…</p>}

        {canChooseProject && <>
          <div>
            <h3 className="text-sm font-semibold text-fg">Choose a Supabase project</h3>
            <p className="mt-1 text-xs leading-relaxed text-fg-muted">Choose the database that will hold this app&apos;s data. Apps using the same Supabase project also share its sign-in accounts.</p>
          </div>
          {projects && projects.organizations.length > 1 && <div className="space-y-2">
            <Label htmlFor={`${id}-organization`}>Organization</Label>
            <DataSelect id={`${id}-organization`} value={organization} disabled={Boolean(busy)} onChange={(event) => { setOrganization(event.target.value); setSelectedProject(""); }}>
              <option value="all">All organizations</option>
              {projects.organizations.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </DataSelect>
          </div>}
          <Input aria-label="Search Supabase projects" placeholder="Search projects…" value={search} onChange={(event) => setSearch(event.target.value)} disabled={Boolean(busy)} />
          {busy === "projects" ? <div role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-fg-muted"><Spinner />Loading projects…</div> : projects && <div role="radiogroup" aria-label="Supabase projects" className="grid min-w-0 gap-3 @[38rem]/data:grid-cols-2">
            {filtered.map((project) => <label key={project.id} className={cn("flex min-w-0 cursor-pointer items-start gap-3 rounded-md border p-3", selectedProject === project.id ? "border-brand bg-surface-2" : "border-line")}>
              <input type="radio" name={`${id}-project`} value={project.id} checked={selectedProject === project.id} onChange={() => setSelectedProject(project.id)} disabled={Boolean(busy)} className="mt-1 accent-brand" />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-fg">{project.name}</span><span className="mt-1 block text-xs text-fg-muted">{project.organizationName} · {project.region}</span></span>
              {selectedProject === project.id && <Check className="mt-0.5 size-4 shrink-0 text-brand" />}
            </label>)}
            {filtered.length === 0 && <p className="text-sm text-fg-muted">{projects.projects.length ? "No projects match your search." : "No Supabase projects were found. Create one in Supabase, then refresh the list."}</p>}
          </div>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="ghost" size="sm" disabled={Boolean(busy)} onClick={() => void loadProjects()}><RefreshCw /> Refresh projects</Button>
            <Button disabled={!selectedProject || Boolean(busy)} loading={busy === "connect"} onClick={() => void run("connect", async () => {
              const next = await connectSupabaseProject(projectId, selectedProject);
              if (mountedRef.current) onConnected(next);
            })}>{initialBuild ? "Connect and build app" : "Connect project"}</Button>
          </div>
        </>}
      </>}
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <Button variant="ghost" size="sm" disabled={Boolean(busy)} loading={busy === "refresh"} onClick={() => void refresh()}><RefreshCw /> Refresh connection</Button>
        {state.canManage && !state.connection && !state.localAvailable && <a href="https://supabase.com/dashboard/new" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-sm text-xs text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">Create a Supabase project <ExternalLink className="size-3.5" /></a>}
        {!initialBuild && <Button variant="ghost" size="sm" onClick={onOpenConnection} disabled={Boolean(busy)}>Authentication settings</Button>}
      </div>
      {initialBuild && !state.connection && state.status !== "unavailable" && onContinueWithoutDatabase && <div className="space-y-1 border-t border-line pt-4">
        <Button variant="ghost" size="sm" onClick={onContinueWithoutDatabase} disabled={Boolean(busy)}>Connect later and build</Button>
        <p className="text-xs leading-relaxed text-fg-muted">Start with the design now. Come back to Data when you want your app to save real information.</p>
      </div>}
    </div>
  );
}
