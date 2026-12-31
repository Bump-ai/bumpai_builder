"use client";
import * as React from "react";
import { BookOpen, CheckCircle2, ChevronDown, ChevronRight, ExternalLink, Lock, Network, Trash2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { apiClient } from "@/lib/api/client";
import { ConnectionAudience, type Sharing } from './connection-audience';
import { GOOGLE_SCOPES, SEARCH_CONSOLE_SETUP_PROMPT, type ConnectorState } from "@/lib/builder/connectors";
import { cn } from "@/lib/utils";

export const searchConnectorEvent = "bump:open-search-connector";
export function openSearchConnector(connectionId?: string, createForLink = false) { window.dispatchEvent(new CustomEvent(searchConnectorEvent, { detail: { connectionId, createForLink } })); }
export const connectorBase = (projectId: string) => "/api/projects/" + encodeURIComponent(projectId) + "/analytics/seo";
export const workspaceSearchConsoleBase = (workspaceId: string) => "/api/workspaces/" + encodeURIComponent(workspaceId) + "/search-console";
export function SearchConsoleIcon({ active = false, className }: { active?: boolean; className?: string }) {
  return <span className={cn("relative grid size-10 shrink-0 place-items-center rounded-lg bg-white", className)} aria-hidden>
    <svg viewBox="0 0 32 32" className="size-7"><rect x="17" y="3" width="8" height="25" rx="4" fill="#4285f4" /><rect x="9" y="12" width="8" height="16" rx="4" fill="#34a853" /><circle cx="9" cy="23" r="5" fill="#fbbc04" /><path d="m4 27-2 3" stroke="#fbbc04" strokeWidth="3" strokeLinecap="round" /></svg>
    {active && <span className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border border-surface-1 bg-emerald-500" />}
  </span>;
}

type SearchConsoleAuthorization = { scopes: string[]; connectionId?: string; accountOnly?: boolean; sharing?: Sharing; sharedWith?: string[] };

export async function authorizeSearchConsole(
  base: string,
  prepare: () => SearchConsoleAuthorization | Promise<SearchConsoleAuthorization>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (typeof BroadcastChannel !== "function") throw new Error("This browser cannot complete Google sign-in. Try a current version of your browser.");
  const popup = window.open("", "_blank", "popup,width=620,height=760");
  if (!popup) throw new Error("Allow popups for Bump AI, then try connecting to Google again.");
  try {
    popup.opener = null;
    popup.focus();
    // Open the popup during the click, before reconnect may need to fetch the saved scopes.
    const request = await prepare();
    signal?.throwIfAborted();
    const result = await apiClient.post<{ url: string; resultId: string }>(
      base + "/google/connect", { ...request, popup: true }, { signal },
    );
    signal?.throwIfAborted();
    const destination = new URL(result.url);
    if (destination.origin !== "https://accounts.google.com") throw new Error("Invalid Google authorization URL.");
    if (!result.resultId) throw new Error("Google authorization could not be started. Try again.");
    await new Promise<void>((resolve, reject) => {
      const channel = new BroadcastChannel("bump:search-console:" + result.resultId);
      let closedAt = 0;
      const finish = (error?: unknown) => {
        clearInterval(timer);
        channel.close();
        signal?.removeEventListener("abort", abort);
        popup.close();
        if (error) reject(error);
        else resolve();
      };
      const failed = () => finish(new Error("Google authorization did not complete. Try connecting again."));
      const abort = () => finish(signal?.reason);
      channel.onmessage = event => {
        if (event.data === "connected") finish();
        if (event.data === "error") failed();
      };
      const deadline = Date.now() + 10 * 60_000;
      const timer = window.setInterval(() => {
        if (popup.closed && !closedAt) closedAt = Date.now();
        if (Date.now() > deadline || closedAt && Date.now() - closedAt > 1500) failed();
      }, 350);
      signal?.addEventListener("abort", abort, { once: true });
      try {
        popup.location.replace(destination.href);
        popup.focus();
      } catch (error) { finish(error); }
    });
    signal?.throwIfAborted();
    window.dispatchEvent(new Event("bump:search-connector-changed"));
  } catch (error) { popup.close(); throw error; }
}

const badge = "rounded bg-surface-3 px-1.5 py-0.5 text-[11px] font-medium text-fg-muted";
const docs = "https://developers.google.com/webmaster-tools";
export function SearchConsoleConnection({ projectId, workspaceId, initialConnectionId, onSetup, onChange, oauthResult, onCreateClose }: {
  projectId?: string; workspaceId?: string; initialConnectionId?: string; onSetup?: (prompt: string) => void; onChange?: () => void; oauthResult?: string; onCreateClose?: () => void;
}) {
  const base = projectId ? connectorBase(projectId) : workspaceSearchConsoleBase(workspaceId!);
  const [state, setState] = React.useState<ConnectorState>();
  const [selected, setSelected] = React.useState(initialConnectionId);
  const [filter, setFilter] = React.useState("all");
  const [sort, setSort] = React.useState<"name" | "sharing" | "projects">("name");
  const [error, setError] = React.useState(oauthResult === 'error' ? 'Google authorization did not complete. Try connecting again.' : '');
  const [busy, setBusy] = React.useState(false);
  const authorization = React.useRef<AbortController>(null);
  React.useEffect(() => () => authorization.current?.abort(), []);
  const [scopeEdit, setScopeEdit] = React.useState(false);
  const [scopes, setScopes] = React.useState<string[]>(() => onCreateClose ? [GOOGLE_SCOPES[0].id] : GOOGLE_SCOPES.map(item => item.id));
  const [sharing, setSharing] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [options, setOptions] = React.useState(false);
  const [connecting, setConnecting] = React.useState(Boolean(onCreateClose));
  const [name, setName] = React.useState("");
  const [memberIds, setMemberIds] = React.useState<string[]>([]);
  const [newSharing, setNewSharing] = React.useState<Sharing>('private');
  const [newPeople, setNewPeople] = React.useState<string[]>([]);
  const [editingSharing, setEditingSharing] = React.useState<Sharing>('private');
  const connection = state?.connections.find(item => item.id === selected);
  const canEdit = Boolean(state?.canManage && connection?.mine);
  const canConnect = Boolean(state?.configured && state.canManage && (onCreateClose || !projectId || state.published));
  const canCreate = canConnect && state?.canCreate !== false;
  const hasConnections = Boolean(state?.connections.length);
  const load = React.useCallback(async () => { const next = await apiClient.get<ConnectorState>(base + "/connectors"); setState(next); return next; }, [base]);
  React.useEffect(() => { let current = true; void apiClient.get<ConnectorState>(base + "/connectors").then(result => { if (current) setState(result); }, error => { if (current) setError(error.message); }); return () => { current = false; }; }, [base]);
  React.useEffect(() => { setSelected(initialConnectionId); }, [initialConnectionId]);
  React.useEffect(() => {
    setName(connection?.name || ""); setScopes(connection?.selectedScopes.length ? connection.selectedScopes : onCreateClose ? [GOOGLE_SCOPES[0].id] : GOOGLE_SCOPES.map(item => item.id));
    setMemberIds(connection?.sharedWith.map(item => item.userId) || []); setEditingSharing(connection?.sharing || "private");
    setScopeEdit(false); setSharing(false); setConfirmDelete(false);
  }, [connection, onCreateClose]);
  async function action(work: () => Promise<unknown>) {
    setBusy(true); setError("");
    try { await work(); await load(); onChange?.(); window.dispatchEvent(new Event("bump:search-connector-changed")); }
    catch (error) { setError(error instanceof Error ? error.message : "The connection could not be updated."); }
    finally { setBusy(false); }
  }
  const save = (change: Record<string, unknown>) => action(() => apiClient.patch(base + "/connectors/" + connection!.id, change));
  async function connect(id?: string, selectedScopes = scopes) {
    if (authorization.current) return;
    const controller = new AbortController();
    authorization.current = controller;
    setBusy(true); setError("");
    try {
      await authorizeSearchConsole(base, () => ({ scopes: selectedScopes, connectionId: id, accountOnly: Boolean(onCreateClose), sharing: newSharing, sharedWith: newPeople }), controller.signal);
      if (onCreateClose) { onCreateClose(); return; }
      const next = await load();
      setSelected(next.currentId ?? id);
      setConnecting(false); setNewSharing("private"); setNewPeople([]);
      onChange?.();
      if (next.published) onSetup?.(SEARCH_CONSOLE_SETUP_PROMPT);
    } catch (error) {
      if (!controller.signal.aborted) setError((error as Error).message);
    } finally {
      authorization.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  function scopeRows(editable: boolean) {
    return <div className="space-y-1">{GOOGLE_SCOPES.map(scope => {
      const granted = connection?.scopes.includes(scope.id) || scope.required && connection?.scopes.includes(GOOGLE_SCOPES[1].id);
      return <label key={scope.id} className="flex items-start gap-3 rounded-lg border border-line bg-surface-3 px-3 py-2.5">
        <span className="min-w-0 flex-1"><span className="text-sm font-semibold">{scope.label}</span>{scope.required && <span className="ml-1.5 rounded bg-blue-500/15 px-1 text-[10px] text-blue-400">Required</span>}
          {!granted && connection && scopes.includes(scope.id) && <span className={"ml-2 " + badge}>New</span>}
          <code className="mt-0.5 block break-all text-xs text-fg-muted">{scope.id}</code></span>
        <input type="checkbox" aria-label={scope.label} className="mt-1 size-4 accent-blue-500" disabled={!editable || scope.required || busy} checked={scopes.includes(scope.id)} onChange={event => setScopes(current => event.target.checked ? [...current, scope.id] : current.filter(id => id !== scope.id))} />
      </label>;
    })}</div>;
  }
  if (!state && !error) return <p role="status" className="p-4 text-sm text-fg-muted">Loading Google Search Console…</p>;
  const visible = state?.connections.filter(item => filter === "all" || (filter === "mine" ? item.mine : !item.mine)).sort((a, b) => sort === "projects" ? b.projects.length - a.projects.length : a[sort].localeCompare(b[sort])) || [];
  return <div className="space-y-4 text-fg">
    {error && !connecting && <p role="alert" className="rounded-lg border border-danger-text/30 p-3 text-sm text-danger-text">{error}</p>}
    {selected && !connection && state && <p className="text-sm text-fg-muted">This connection is unavailable or has been removed.</p>}
    <div className="rounded-xl border border-line bg-surface-2">
      <div className="flex flex-wrap items-center gap-3 p-3"><SearchConsoleIcon active={connection?.status === "connected" || !connection && Boolean(state?.connections.length)} />
        <div className="min-w-0 flex-1"><h3 className="inline text-sm font-semibold">{connection?.name || "Google Search Console"}</h3>
          {(connection || hasConnections) ? <span className="ml-2 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[11px] text-emerald-400">{connection ? connection.status === "connected" ? "Connected" : connection.status === "disabled" ? "Disabled" : "Reconnect needed" : "Connected"}</span> : <span className={"ml-2 " + badge}>Not connected</span>}
          {connection && <span className={"ml-2 inline-flex items-center gap-1 " + badge}>{connection.sharing === "private" ? <Lock className="size-3" /> : <Users className="size-3" />}{connection.sharing === "private" ? "Private" : "Shared"}</span>}
        </div>
        {connection ? <a href={docs} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-fg-muted"><BookOpen className="size-3.5" />Docs</a> : <>
          <Button size="sm" title={state?.canCreate === false ? "Your workspace restricts new Search Console connections." : undefined} disabled={busy || !canCreate} onClick={() => {
            setScopes([GOOGLE_SCOPES[0].id]); setNewSharing('private'); setNewPeople([]); setConnecting(true);
          }}>{busy ? 'Connecting…' : 'Connect'}</Button>
          <div className="relative"><Button size="sm" variant="ghost" aria-expanded={options} onClick={() => setOptions(!options)}>More options <ChevronDown /></Button>
            {options && <div className="absolute right-0 top-full z-20 mt-1 w-72 rounded-xl border border-line bg-surface-2 p-1 shadow-xl">
              <button disabled={!canCreate || busy} className="w-full rounded-lg p-3 text-left hover:bg-surface-3 disabled:opacity-50" onClick={() => { setOptions(false); setScopes(GOOGLE_SCOPES.map(item => item.id)); setConnecting(true); }}><span className="block text-sm font-semibold">Connect with setup permissions</span><span className="text-xs text-fg-muted">Also request access for ownership verification and sitemap submission.</span></button>
            </div>}
          </div>
        </>}
      </div>
      {connection && <div className="flex flex-wrap justify-between gap-2 border-t border-line px-4 py-2 text-xs text-fg-muted"><span>Created by <span className="text-fg">{connection.ownerName}</span>{connection.mine ? " (you)" : ""}</span><span className="flex items-center gap-1">Type <Network className="size-3" />Project</span></div>}
    </div>
    {connection ? <>
      <button type="button" className="text-xs text-fg-muted hover:text-fg" onClick={() => setSelected(undefined)}>Google Search Console / All connections</button>
      <Section title="Details" trailing={connection.name}><label className="block text-sm">Display name<input aria-label="Connection display name" value={name} disabled={!canEdit || busy} onChange={event => setName(event.target.value)} maxLength={100} className="mt-2 block h-9 w-full rounded-lg border border-line bg-surface-3 px-3" /></label><p className="mt-2 text-xs text-fg-muted">A name to recognize this connection in Bump AI.</p>{canEdit && name !== connection.name && <Button size="sm" className="mt-3" disabled={busy || !name.trim()} onClick={() => void save({ name })}>Save name</Button>}</Section>
      <Section title="Configure connection" open key={connection.id}>
        <div className="mb-3 flex items-center justify-between"><h4 className="text-sm font-semibold">Scopes</h4>{canEdit && <Button size="sm" variant="secondary" disabled={busy} onClick={() => setScopeEdit(!scopeEdit)}>{scopeEdit ? "Cancel" : "Edit"}</Button>}</div>
        {scopeRows(canEdit && scopeEdit)}
        <p className="mt-3 text-xs leading-5 text-fg-muted">Scopes determine which Google actions this connection can perform. Google asks you to approve the selected permissions. Existing Google grants stay in place; deselecting a scope limits its use in Bump AI.</p>
        {canEdit && <div className="mt-4 flex gap-2">{scopeEdit && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void save({ scopes })}>Save scopes</Button>}<Button size="sm" disabled={busy || !canConnect} onClick={() => void connect(connection.id)}>{busy ? "Connecting…" : "Reconnect"}</Button></div>}
        <p className="mt-2 text-xs text-fg-muted">Google sign-in opens in a separate window.</p>
      </Section>
      <Section title="Sharing" trailing={connection.sharing === "private" ? "Private" : "Shared"}>
        <p className="text-sm font-semibold">{connection.sharing === "private" ? "Only the connection owner can use this account." : connection.sharing === "workspace" ? "Available to members of this workspace." : connection.sharedWith.length + " people have access to this connection."}</p>
        <p className="mt-2 text-sm text-fg-muted">People with access can link this account to projects they manage in this workspace.</p>
        {canEdit && <><ConnectionAudience sharing={editingSharing} people={memberIds} members={(state?.members || []).filter(m => m.userId !== connection.ownerId).map(m => ({ id: m.userId, name: m.name, email: m.email }))}
          owner={connection.ownerName + ' (you)'} onSharing={mode => { setEditingSharing(mode); setSharing(true); }} onPeople={ids => { setMemberIds(ids); setSharing(true); }} />
          {sharing && <Button className="mt-3" size="sm" disabled={busy} onClick={() => void save({ sharing: editingSharing, sharedWith: memberIds })}>Save access</Button>}</>}
      </Section>
      <section className="rounded-xl border border-line bg-surface-2 p-4"><h4 className="text-sm font-semibold">Connection settings</h4><div className="mt-4 flex flex-wrap items-center justify-between gap-4"><div className="min-w-0 flex-1 basis-64"><p className="text-sm font-semibold">Ask before making changes</p><p className="mt-1 text-sm text-fg-muted">Bump AI requests approval before verifying ownership or submitting sitemaps. Reading data does not require approval.</p></div><select aria-label="Ask before making changes" className="h-9 max-w-full rounded-lg border border-line bg-surface-3 py-1 pl-3 pr-8 text-sm text-fg" disabled={!canEdit || busy} value={connection.approval} onChange={event => void save({ approval: event.target.value })}><option value="ask">Ask each time</option><option value="allow">Always allow</option></select></div></section>
      <section className="border-t border-line pt-6"><h4 className="font-semibold">Linked projects</h4><p className="mt-1 text-sm text-fg-muted">Projects using this connection that you have access to.</p>
        <div className="mt-4 overflow-hidden rounded-xl border border-line"><table className="w-full text-left text-sm"><thead className="bg-surface-3 text-fg-muted"><tr><th className="p-3 font-normal">Project name</th><th className="p-3 font-normal">Connection</th></tr></thead><tbody>{connection.projects.map(project => <tr key={project.id} className="border-t border-line bg-surface-2"><td className="p-3"><a href={"/projects/" + project.id + "/builder"} className="hover:underline">{project.name}</a>{project.current && <span className={"ml-2 " + badge}>Current</span>}</td><td className="p-3 text-fg-muted">Project</td></tr>)}</tbody></table>{!connection.projects.length && <p className="p-3 text-sm text-fg-muted">No linked projects visible to you.</p>}</div>
        {projectId && state?.canManage && state.currentId !== connection.id && <Button size="sm" className="mt-3" disabled={busy || !state.published || !connection.enabled} onClick={() => void action(() => apiClient.post(base + "/connectors/" + connection.id + "/link", {}))}>Use in this project</Button>}
        {state?.currentId === connection.id && state.canManage && <div className="mt-3 flex flex-wrap gap-2">{onSetup && state.published && <Button size="sm" disabled={busy || !connection.enabled} onClick={() => onSetup(SEARCH_CONSOLE_SETUP_PROMPT)}>Set up this project</Button>}<Button size="sm" variant="secondary" disabled={busy} onClick={() => void action(() => apiClient.delete(base + "/google"))}>Unlink this project</Button></div>}
      </section>
      {canEdit && <section className="border-t border-line py-5"><h4 className="text-sm font-semibold">Delete this connection</h4><p className="mt-1 text-sm text-fg-muted">Permanently remove saved credentials and disconnect every linked project. Your Google account and Search Console properties remain.</p>{confirmDelete ? <div className="mt-3 flex flex-wrap items-center gap-2"><span className="text-sm">Delete from all linked projects?</span><Button size="sm" variant="destructive" disabled={busy} onClick={() => void action(async () => { await apiClient.delete(base + "/connectors/" + connection.id); setSelected(undefined); })}>Delete permanently</Button><Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button></div> : <Button size="sm" variant="destructive" className="mt-3" onClick={() => setConfirmDelete(true)}><Trash2 />Delete</Button>}</section>}
    </> : <>
      <section><h4 className="font-semibold">Overview</h4><p className="mt-2 text-sm text-fg-muted">Read Google search performance, check verified properties, and manage your published website’s sitemaps.</p>{!state?.configured && <p className="mt-2 text-sm text-fg-muted">Google Search Console OAuth is not configured in this environment.</p>}{projectId && state && !state.published && <p className="mt-2 text-sm text-fg-muted">Publish this app to use project-specific reports, ownership verification, and sitemap submission.</p>}</section>
      {hasConnections ? <section className="pt-2"><div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h4 className="font-semibold">Connections</h4><div className="flex rounded-full border border-line p-0.5">{[["mine", "Created by me"], ["shared", "Shared with me"], ["all", "All"]].map(([value, label]) => <button key={value} aria-pressed={filter === value} className="rounded-full px-3 py-1 text-xs text-fg-muted aria-pressed:bg-surface-3 aria-pressed:text-fg" onClick={() => setFilter(value)}>{label}</button>)}</div></div>
        <div className="overflow-x-auto rounded-xl border border-line"><table className="w-full min-w-[420px] text-left text-sm"><thead className="bg-surface-3 text-fg-muted"><tr>{[["name", "Name"], ["sharing", "Visibility"], ["type", "Type"], ["projects", "Projects"]].map(([key, title]) => <th key={key} className="p-3 font-normal">{key === "type" ? title : <button onClick={() => setSort(key as typeof sort)}>{title} {sort === key ? "↑" : "↕"}</button>}</th>)}</tr></thead><tbody>{visible.map(item => <tr key={item.id} className="border-t border-line bg-surface-2"><td className="p-3"><button className="text-left font-semibold hover:underline" onClick={() => setSelected(item.id)}>{item.name}</button><p className="mt-1 text-xs text-fg-muted">{item.ownerName}{item.mine ? " (you)" : ""}</p></td><td className="p-3"><span className={badge}>{item.sharing === "private" ? "Private" : "Shared"}</span></td><td className="p-3"><span className={badge}>Project</span></td><td className="p-3">{item.projects.length}</td></tr>)}</tbody></table>{!visible.length && <p className="px-3 py-8 text-center text-sm text-fg-muted">{state?.connections.length ? "No connections match this filter." : "No Google Search Console connections yet."}</p>}</div>
      </section> : <div className="flex min-h-52 flex-col items-center justify-center gap-2 px-4 text-center"><Network aria-hidden className="mb-3 size-10 text-fg-muted" /><p className="text-sm font-semibold">No connections yet</p><p className="text-sm text-fg-muted">Connect Google Search Console to use it in your projects.</p></div>}
      <section className="space-y-3 pt-2"><h4 className="font-semibold">Features</h4><p className="text-sm text-fg-muted">Use a shared Google account for this project’s search reports and Builder tasks.</p><div className="rounded-xl border border-line p-4"><h5 className="flex items-center gap-2 text-sm font-semibold"><Network className="size-4" />Project connector</h5><ul className="mt-3 list-disc space-y-1 pl-4 text-sm text-fg-muted"><li>The server holds the credential; it is never added to app source or agent messages.</li><li>Linked projects can read their own search reports and request approved setup actions.</li></ul>{state?.connections.filter(item => item.mine).map(item => <div key={item.id} className="mt-3 flex items-center justify-between gap-2 border-t border-line pt-3 text-sm"><span>{item.name} <span className={badge}>{item.enabled ? "Enabled" : "Disabled"}</span></span><Button size="sm" variant="secondary" disabled={busy} onClick={() => void action(() => apiClient.patch(base + "/connectors/" + item.id, { enabled: !item.enabled }))}>{item.enabled ? "Disable" : "Enable"}</Button></div>)}</div></section>
      <section className="border-t border-line py-5"><h4 className="font-semibold">Details</h4><div className="mt-3 flex flex-wrap gap-x-10 gap-y-3 text-sm"><div><p className="text-fg-muted">Created by</p>Bump AI</div><a href={docs} target="_blank" rel="noreferrer" className="hover:underline"><span className="block text-fg-muted">Docs</span>Google Search Console <ExternalLink className="inline size-3" /></a><a href="https://policies.google.com/terms" target="_blank" rel="noreferrer" className="hover:underline"><span className="block text-fg-muted">Terms</span>Google terms <ExternalLink className="inline size-3" /></a></div></section>
    </>}
    <Dialog open={connecting} onOpenChange={next => { if (busy) return; if (!next && onCreateClose) onCreateClose(); else setConnecting(next); }}>
      <DialogContent className="max-w-xl">
        <DialogTitle>Connect Google Search Console</DialogTitle>
        <DialogDescription>Choose the permissions you want to grant. Bump AI uses them to show search reports and help set up linked sites.</DialogDescription>
        {scopeRows(true)}
        <details className="rounded-lg border border-line p-3"><summary>Sharing · {newSharing === 'private' ? 'Private' : 'Shared'}</summary><ConnectionAudience sharing={newSharing} people={newPeople} members={(state?.members || []).map(m => ({ id: m.userId, name: m.name, email: m.email }))} onSharing={setNewSharing} onPeople={setNewPeople} /></details>
        <p className="text-xs text-fg-muted">If you ask the Builder to analyze a report, the selected AI provider processes the results needed for your request. <a className="underline" href="/privacy" target="_blank" rel="noreferrer">Privacy policy</a></p>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={() => onCreateClose ? onCreateClose() : setConnecting(false)}>Cancel</Button>
          <Button disabled={busy || !canCreate} onClick={() => void connect()}>{busy ? "Waiting for Google…" : "Continue with Google"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </div>;
}

function Section({ title, trailing, children, open }: { title: string; trailing?: string; children: React.ReactNode; open?: boolean }) {
  return <details open={open} className="group/section rounded-xl border border-line bg-surface-1"><summary className="flex cursor-pointer list-none items-center gap-3 p-4 [&::-webkit-details-marker]:hidden"><CheckCircle2 aria-hidden className="size-4 text-emerald-500" /><span className="text-sm font-semibold">{title}</span><span className="ml-auto text-xs text-fg-muted">{trailing}</span><ChevronRight aria-hidden className="size-4 text-fg-muted group-open/section:rotate-90" /></summary><div className="border-t border-line p-4">{children}</div></details>;
}

export function SearchConsoleConnectorDialog({ projectId, onSetup }: { projectId: string; onSetup?: (prompt: string) => void }) {
  const [open, setOpen] = React.useState(false), [id, setId] = React.useState<string>();
  const [createForLink, setCreateForLink] = React.useState(false);
  const close = React.useCallback(() => setOpen(false), []);
  React.useEffect(() => { const listener = (event: Event) => { setId((event as CustomEvent).detail?.connectionId); setCreateForLink((event as CustomEvent).detail?.createForLink === true); setOpen(true); }; window.addEventListener(searchConnectorEvent, listener); return () => window.removeEventListener(searchConnectorEvent, listener); }, []);
  return <Dialog open={open} onOpenChange={setOpen}><DialogContent className="flex h-[calc(100dvh-2rem)] max-w-5xl flex-col gap-0 overflow-hidden rounded-2xl p-0"><DialogTitle className="border-b border-line px-5 py-4 pr-12 text-sm"><span className="font-normal text-fg-muted">Connectors / </span>Google Search Console</DialogTitle><DialogDescription className="sr-only">Manage Google permissions, sharing and linked projects.</DialogDescription><div className="min-h-0 flex-1 overflow-auto p-5">{open && <SearchConsoleConnection projectId={projectId} initialConnectionId={id} onCreateClose={createForLink ? close : undefined} onSetup={onSetup ? prompt => { setOpen(false); onSetup(prompt); } : undefined} />}</div></DialogContent></Dialog>;
}
