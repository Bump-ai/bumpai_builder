"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SiGithub } from "react-icons/si";
import { ArrowUpRight, Check, ChevronDown, Copy, GitBranch, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useWorkspace } from "@/contexts/workspace-context";
import { apiClient } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import { GitHubLinkedProjects } from "./github-linked-projects";

export const githubInput = "w-full rounded-lg border border-line bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand";
export type GitHubConnection = { id: string; githubId?: number; login: string; label?: string; own: boolean; links: number; updatedAt: string; scopes: string[]; method: string; allowWrites: boolean };
type Accounts = { configured: boolean; accounts: GitHubConnection[] };
type Repo = { owner: string; name: string; branch: string; status: string; checkedAt?: string; syncedAt?: string; nextBranch?: string; recoveryBranch?: string };
type ProjectGit = { configured: boolean; canManage: boolean; workspaceId: string; repository: Repo | null };
type Installation = { id: number; account: { login: string }; repository_selection: string };
const statusText: Record<string, [string, string]> = {
  initializing: ["Connecting", "Creating the private repository and copying your project."],
  syncing: ["Syncing changes", "Waiting for Builder edits to finish, then synchronizing the active branch."],
  synced: ["Up to date", "The saved project and GitHub branch are in sync."],
  ahead: ["Changes on GitHub", "New commits will be brought into the project automatically."],
  diverged: ["Changes on both sides", "Bump AI saves local work on a recovery branch before applying GitHub changes."],
  reconnect: ["Reconnect GitHub", "Restore repository access in GitHub, then check the connection again."],
  error: ["Sync needs attention", "Check repository access and branch protection, then try again."],
};
const when = (value?: string) => value ? new Date(value).toLocaleString() : "Not yet";
export function GitHubIcon() { return <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-line bg-surface-3"><SiGithub className="size-6" aria-hidden /></span>; }

export async function authorizeGitHub(workspaceId: string, kind: "git" | "api", returnTo: string, extra: Record<string, unknown> = {}) {
  const result = await apiClient.post<{ url: string }>(`/api/integrations/github/${kind}/start`, { workspaceId, returnTo, ...extra });
  if (new URL(result.url).origin !== "https://github.com") throw new Error("Unexpected GitHub authorization address.");
  window.location.assign(result.url);
}

export function GitHubGitSettings({ projectId }: { projectId?: string }) {
  const { activeWorkspaceId } = useWorkspace();
  const [project, setProject] = useState<ProjectGit>();
  const [accounts, setAccounts] = useState<Accounts>();
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const errorMessage = error || connectionError || loadError;
  const [busy, setBusy] = useState(false);
  const [chooser, setChooser] = useState(false);
  const [accountId, setAccountId] = useState("");
  const [installations, setInstallations] = useState<Installation[]>();
  const [installationId, setInstallationId] = useState("");
  const [remove, setRemove] = useState<GitHubConnection | "project" | null>(null);
  const [branches, setBranches] = useState<string[]>();
  const [branchOpen, setBranchOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [branchQuery, setBranchQuery] = useState("");
  const [cloneMode, setCloneMode] = useState("HTTPS");
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState("");
  const [providerOpen, setProviderOpen] = useState(!projectId);
  const [selectedAccount, setSelectedAccount] = useState<string>();
  const workspaceId = project?.workspaceId ?? activeWorkspaceId;
  const base = `/api/projects/${projectId}/github/git`;
  const returnTo = projectId ? `/projects/${projectId}/builder?view=git` : "/settings/git";
  const repo = project?.repository;
  const repoUrl = repo ? `https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}` : "";
  const canManage = projectId ? project?.canManage : true;
  const accountDetail = accounts?.accounts.find(account => account.id === selectedAccount);
  const loadVersion = useRef(0);
  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    const p = projectId ? await apiClient.get<ProjectGit>(`/api/projects/${projectId}/github/git`) : undefined;
    const id = p?.workspaceId ?? activeWorkspaceId;
    const value = id ? await apiClient.get<Accounts>(`/api/integrations/github/git/accounts?workspaceId=${id}`) : undefined;
    if (version === loadVersion.current) {
      setProject(p); setAccounts(value); setLoadError("");
      if (p?.repository) setChooser(false);
      // A failed HTTP response can arrive after repository creation. Maintenance
      // finishes that sync; only confirmed success clears its connection error.
      if (p?.repository?.status === "synced") setConnectionError("");
    }
    return p;
  }, [projectId, activeWorkspaceId]);
  useEffect(() => {
    setAccounts(undefined); setProject(undefined); setError(""); setLoadError(""); setConnectionError("");
    void load().catch(reason => setLoadError(reason.message));
    return () => { loadVersion.current++; };
  }, [load]);
  useEffect(() => {
    if (!projectId) return;
    const refresh = () => { if (!document.hidden) void load().catch(reason => setLoadError(reason.message)); };
    const timer = window.setInterval(refresh, 10_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [load, projectId]);
  async function run(action: () => Promise<unknown>, connecting = false) {
    setBusy(true); setError(""); setNotice("");
    if (connecting) setConnectionError("");
    try { await action(); }
    catch (reason) { (connecting ? setConnectionError : setError)((reason as Error).message); }
    finally {
      // Reconcile even after a failure, without repeating the mutation.
      await load().catch(reason => setLoadError(reason.message));
      setBusy(false);
    }
  }
  const authorize = (install = false) => run(() => authorizeGitHub(workspaceId!, "git", returnTo, { install }));
  async function connectAccount(id: string) {
    await run(async () => {
      const result = await apiClient.get<{ installations: Installation[] }>(`/api/integrations/github/git/accounts/${id}/installations?workspaceId=${workspaceId}`);
      if (result.installations.length === 1 && result.installations[0].repository_selection === 'all') {
        await apiClient.post(base, { action: 'connect', accountId: id, installationId: result.installations[0].id });
      } else { setAccountId(id); setChooser(true); }
    }, true);
  }
  useEffect(() => {
    setInstallations(undefined); setInstallationId("");
    if (!accountId || !workspaceId) return;
    let current = true;
    void apiClient.get<{ installations: Installation[] }>(`/api/integrations/github/git/accounts/${accountId}/installations?workspaceId=${workspaceId}`)
      .then(value => { if (current) setInstallations(value.installations); }, reason => { if (current) setError(reason.message); });
    return () => { current = false; };
  }, [accountId, workspaceId]);
  const clone = repo ? cloneMode === "SSH" ? `git@github.com:${repo.owner}/${repo.name}.git` : cloneMode === "GitHub CLI" ? `gh repo clone ${repo.owner}/${repo.name}` : `${repoUrl}.git` : "";
  if (!projectId && accountDetail && workspaceId) return <section className="mx-auto max-w-4xl space-y-6" aria-label="GitHub connection details">
    <button type="button" className="text-sm text-fg-muted" onClick={() => setSelectedAccount(undefined)}>‹ GitHub connections</button>
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-2 p-4">
      <GitHubIcon /><div className="flex-1"><h1 className="font-semibold">{accountDetail.label || accountDetail.login}</h1><p className="mt-1 text-xs text-fg-muted">{accountDetail.login}{accountDetail.own ? ' (you)' : ''} · Updated {when(accountDetail.updatedAt)}</p></div>
      <a href="https://github.com/settings/installations" target="_blank" rel="noreferrer" className="text-sm text-fg-muted hover:underline">Configure on GitHub ↗</a>
    </div>
    <div><h2 className="font-semibold">Linked projects</h2><p className="mt-1 text-sm text-fg-muted">Projects using this connection for code synchronization.</p></div>
    <GitHubLinkedProjects accountId={accountDetail.id} workspaceId={workspaceId} kind="git" />
    {accountDetail.own && <div className="space-y-3 border-t border-line pt-5"><h2 className="font-semibold">Remove connection</h2><p className="text-sm text-fg-muted">Stops sync for {accountDetail.links} linked projects. Project source and GitHub repositories are kept.</p><Button size="sm" variant="outline" onClick={() => { setRemove(accountDetail); setSelectedAccount(undefined); }}>Remove connection</Button></div>}
  </section>;
  if (projectId && !providerOpen) return <section className="mx-auto max-w-4xl space-y-6" aria-label="Git providers">
    <h1 className="text-lg font-semibold">Git</h1><p className="text-sm text-fg-muted">Host your project’s code in your own GitHub repository.</p><p className="text-sm text-fg-muted">Bump AI commits saved edits to your repository and brings changes from the connected branch back into your project. Review pull requests, work in your editor, and keep a copy of your code.</p>
    <button type="button" className="flex w-full items-center gap-3 rounded-xl border border-line bg-surface-2 p-4 text-left hover:bg-surface-3" onClick={() => setProviderOpen(true)}><GitHubIcon /><span className="flex-1"><span className="block text-sm font-semibold">GitHub</span><span className="text-xs text-fg-muted">Two-way sync with a GitHub account or organization</span></span><ArrowUpRight className="size-4" /></button>
    <p className="text-xs text-fg-muted">{repo ? 'This project is linked to GitHub. Open the connection to manage its branch and sync status.' : 'Connecting creates a new private repository. To start from existing code, import its ZIP from the dashboard.'}</p>
  </section>;
  return <section className="mx-auto max-w-4xl space-y-6" aria-label="Git settings">
    <div className="flex items-center justify-between">{projectId ? <button type="button" className="text-sm font-medium" onClick={() => setProviderOpen(false)}>‹ Git</button> : <h1 className="text-lg font-semibold">Git</h1>}<a href="https://docs.github.com/en/apps/using-github-apps" target="_blank" rel="noreferrer" className="text-sm text-fg-muted hover:text-fg">GitHub docs ↗</a></div>
    {!projectId && <p className="text-sm text-fg-muted">Keep your code in GitHub and work in your own tools. Changes sync with the connected branch.</p>}
    {notice && <p role="status" className="rounded-lg border border-line p-3 text-sm text-fg-muted">{notice}</p>}
    {errorMessage && <p role="alert" className="rounded-lg border border-red-500/30 p-3 text-sm">{errorMessage}</p>}
    {typeof window !== "undefined" && new URLSearchParams(window.location.search).get("github") === "error" && <p role="alert" className="text-sm">GitHub authorization did not finish. Try connecting again.</p>}
    {!projectId && <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-2 p-4">
      <GitHubIcon /><div className="flex-1"><h2 className="font-semibold">GitHub</h2><p className="text-xs text-fg-muted">{repo ? "Connected" : "Connect a GitHub account or organization"}</p></div>
      {repo ? <Button variant="outline" size="sm" asChild><a href={repoUrl} target="_blank" rel="noreferrer">View repository <ArrowUpRight className="size-4" /></a></Button>
        : <Button size="sm" disabled={busy || !workspaceId || !accounts?.configured || !canManage} onClick={() => {
          if (!projectId || !accounts?.accounts.some(a => a.own)) void authorize();
          else { setAccountId(accounts.accounts.find(a => a.own)!.id); setChooser(true); }
        }}>{projectId ? "Connect project" : "Add connection"}</Button>}
    </div>}
    {accounts && !accounts.configured && <p className="text-sm text-fg-muted">GitHub sync has not been configured for this environment yet.</p>}
    {!accounts && !errorMessage && <p className="text-sm text-fg-muted">Loading Git connections…</p>}
    {projectId && !repo && <><div className="flex items-center justify-between gap-4"><div><h2 className="font-semibold">Connect project</h2><p className="mt-1 text-sm text-fg-muted">Choose the GitHub account to sync this project with.</p></div><Button size="sm" variant="outline" disabled={busy || !canManage || !accounts?.configured} onClick={() => void authorize()}><Plus className="size-4" />Add connection</Button></div>
      <div className="overflow-hidden rounded-2xl border border-line bg-surface-2"><div className="flex justify-between border-b border-line px-4 py-2 text-xs text-fg-muted"><span>Account</span><span>Actions</span></div>{accounts?.accounts.filter(a => a.own).map(a => <div key={a.id} className="flex items-center gap-3 border-b border-line p-4 last:border-0"><GitHubIcon /><div className="flex-1"><p className="text-sm font-semibold">{a.login}</p><p className="text-xs text-fg-muted">GitHub account</p></div><Button size="sm" variant="outline" disabled={busy || !canManage} onClick={() => void connectAccount(a.id)}>{busy ? 'Connecting…' : 'Connect'}</Button></div>)}{accounts && !accounts.accounts.some(a => a.own) && <p className="p-8 text-center text-sm text-fg-muted">Add a GitHub connection to get started.</p>}</div>
    </>}
    {repo && <>
      <div><h2 className="mb-3 font-semibold">Repository connection</h2><div className="overflow-hidden rounded-2xl border border-line bg-surface-2"><div className="grid grid-cols-[minmax(0,1fr)_8rem_8rem] gap-3 border-b border-line px-4 py-2 text-xs text-fg-muted max-sm:hidden"><span>Repository</span><span className="w-32">Branch</span><span className="w-32">Actions</span></div><div className="grid grid-cols-[minmax(0,1fr)_8rem_8rem] items-center gap-3 p-3 max-sm:flex max-sm:flex-wrap"><span className="flex min-w-0 flex-1 items-center gap-2 break-all text-sm font-medium"><SiGithub className="size-5 shrink-0" />{repo.owner}/{repo.name}</span>
        <Popover open={branchOpen} onOpenChange={open => { setBranchOpen(open); setCreating(false); setBranchQuery(""); if (open) void run(async () => { setBranches((await apiClient.get<{ branches: string[] }>(base + "/branches")).branches); }); }}>
          <PopoverTrigger asChild><Button variant="outline" size="sm" disabled={!canManage || busy}><GitBranch className="size-4" />{repo.nextBranch || repo.branch}<ChevronDown className="size-3.5" /></Button></PopoverTrigger>
          <PopoverContent align="end" className="w-80 space-y-3">
            {creating && <><button type="button" className="text-xs text-fg-muted" onClick={() => { setCreating(false); setBranchQuery(""); }}>← Back to branches</button><p className="text-xs text-fg-muted">Source: {repo.branch}</p></>}
            <input aria-label={creating ? "Branch name" : "Find a branch"} placeholder={creating ? "Branch name" : "Find a branch…"} className={githubInput} value={branchQuery} onChange={event => setBranchQuery(event.target.value)} />
            {creating ? <Button size="sm" disabled={busy || !branchQuery.trim() || branches?.includes(branchQuery)} onClick={() => void run(async () => { await apiClient.post(base, { action: "create", branch: branchQuery }); setBranchOpen(false); })}>Create branch</Button>
              : <><div className="max-h-64 overflow-auto">{!branches ? <p className="text-sm text-fg-muted">Loading branches…</p> : branches.filter(b => b.toLowerCase().includes(branchQuery.toLowerCase())).map(branch => <button key={branch} type="button" disabled={busy} className="flex w-full items-center justify-between rounded p-2 text-left text-sm hover:bg-surface-3" onClick={() => void run(async () => { await apiClient.post(base, { action: "switch", branch }); setBranchOpen(false); })}>{branch}{branch === repo.branch && <Check className="size-4" />}</button>)}{branches && !branches.some(b => b.toLowerCase().includes(branchQuery.toLowerCase())) && <p className="p-2 text-sm text-fg-muted">No matching branches</p>}</div><Button size="sm" variant="ghost" onClick={() => { setCreating(true); setBranchQuery(""); }}><Plus className="size-4" />Create branch</Button></>}
          </PopoverContent>
        </Popover>
        <Popover><PopoverTrigger asChild><Button variant="ghost" size="sm"><span className={cn('size-2 rounded-full', repo.status === 'synced' ? 'bg-emerald-500' : 'bg-amber-500')} />Connected<ChevronDown className="size-3" /></Button></PopoverTrigger><PopoverContent align="end" className="space-y-2"><a href={repoUrl} target="_blank" rel="noreferrer" className="block p-2 text-sm">View on GitHub ↗</a><Button variant="ghost" size="sm" disabled={!canManage || busy} onClick={() => setRemove('project')}>Disconnect</Button></PopoverContent></Popover>
      </div></div></div>
      <div className="space-y-3 rounded-xl border border-line p-4"><div className="flex items-center justify-between gap-3"><h3 className="text-sm font-semibold">{statusText[repo.status]?.[0] || "Checking sync"}</h3><Button size="sm" variant="outline" disabled={busy || !canManage} onClick={() => void run(() => apiClient.post(base, { action: "check" }))}><RefreshCw className={cn("size-3.5", busy && "animate-spin")} />Re-check</Button></div>
        <p className="text-sm text-fg-muted">{statusText[repo.status]?.[1]}</p><p className="text-xs text-fg-muted">Last synced: {when(repo.syncedAt)}<br />Last checked: {when(repo.checkedAt)}</p>
        {repo.status === "reconnect" && <Button size="sm" disabled={busy || !canManage} onClick={() => void authorize(true)}>Reconnect GitHub</Button>}
        {repo.recoveryBranch && <a href={`${repoUrl}/tree/${encodeURIComponent(repo.recoveryBranch)}`} target="_blank" rel="noreferrer" className="block text-sm text-brand-text underline">View saved Bump AI work: {repo.recoveryBranch}</a>}
      </div>
      <Button variant="outline" size="sm" className="w-full" disabled={busy} onClick={() => void run(async () => { const latest = await load(); setNotice(latest?.repository?.recoveryBranch ? 'Saved work is available in the recovery branch linked above.' : 'No saved recovery branch was found for this project.'); })}>Check for saved Bump AI work</Button>
      <div className="space-y-3 pt-3"><h3 className="text-sm font-semibold">Clone repository</h3><div className="inline-flex gap-1 rounded-full border border-line p-1">{["HTTPS", "SSH", "GitHub CLI"].map(mode => <button key={mode} type="button" aria-pressed={cloneMode === mode} className={cn("rounded-full px-3 py-1 text-xs", cloneMode === mode ? "bg-surface-3 text-fg" : "text-fg-muted")} onClick={() => { setCloneMode(mode); setCopied(false); }}>{mode}</button>)}</div><div className="flex items-center gap-2"><input readOnly aria-label="Clone command" value={clone} className={cn(githubInput, "font-mono text-xs")} /><Button size="sm" variant="ghost" aria-label="Copy clone command" onClick={() => void navigator.clipboard.writeText(clone).then(() => setCopied(true), () => setError("Could not copy. Select and copy the command instead."))}>{copied ? <Check className="size-4" /> : <Copy className="size-4" />}</Button></div></div>
      <div className="flex items-center justify-between gap-4 border-t border-line pt-5"><p className="text-sm text-fg-muted">Disconnect to stop syncing. Your GitHub repository and Bump AI project are kept.</p><Button variant="outline" size="sm" disabled={!canManage || busy} onClick={() => setRemove("project")}>Disconnect</Button></div>
    </>}
    {!projectId && accounts && <div className="overflow-x-auto rounded-xl border border-line"><table className="w-full text-left text-sm"><thead className="bg-surface-2 text-xs text-fg-muted"><tr>{["Name", "Projects", "Owner", "Updated", ""].map((label, i) => <th key={i} className="p-3 font-medium">{label}</th>)}</tr></thead><tbody>{accounts.accounts.map(account => <tr key={account.id} className="border-t border-line"><td className="p-3 font-medium"><button type="button" className="hover:underline" onClick={() => setSelectedAccount(account.id)}>{account.label || account.login}</button></td><td className="p-3">{account.links}</td><td className="p-3">{account.login}{account.own && " (you)"}</td><td className="p-3 text-xs text-fg-muted">{when(account.updatedAt)}</td><td className="p-3"><Popover><PopoverTrigger asChild><Button variant="ghost" size="sm">Manage <ChevronDown className="size-3" /></Button></PopoverTrigger><PopoverContent align="end" className="space-y-3"><a href="https://github.com/settings/installations" target="_blank" rel="noreferrer" className="block text-sm">Configure on GitHub ↗</a>{account.own && <Button variant="outline" size="sm" onClick={() => setRemove(account)}>Remove connection</Button>}</PopoverContent></Popover></td></tr>)}{!accounts.accounts.length && <tr><td colSpan={5} className="p-8 text-center text-fg-muted">No GitHub connections yet.</td></tr>}</tbody></table></div>}
    <Dialog open={chooser} onOpenChange={setChooser}><DialogContent><DialogTitle>Connect project to GitHub</DialogTitle><DialogDescription>Create a private repository in the account or organization you choose. Project code will sync in both directions.</DialogDescription>
      <label className="space-y-2 text-sm">GitHub account<select className={githubInput} value={accountId} onChange={event => setAccountId(event.target.value)}>{accounts?.accounts.filter(a => a.own).map(a => <option key={a.id} value={a.id}>{a.login}</option>)}</select></label>
      <label className="space-y-2 text-sm">Repository owner<select className={githubInput} value={installationId} onChange={event => setInstallationId(event.target.value)}><option value="">{installations ? "Select an installation" : "Loading installations…"}</option>{installations?.map(i => <option key={i.id} value={i.id}>{i.account.login}{i.repository_selection !== "all" ? " (limited repository access)" : ""}</option>)}</select></label>
      {notice && <p role="status" className="rounded-lg border border-line p-3 text-sm text-fg-muted">{notice}</p>}
    {errorMessage && <p role="alert" className="text-sm">{errorMessage}</p>}
      <Button variant="outline" disabled={busy} onClick={() => void authorize(true)}>Add a GitHub account or organization</Button>
      <Button disabled={busy || !accountId || !installationId} onClick={() => void run(async () => { await apiClient.post(base, { action: "connect", accountId, installationId: Number(installationId) }); setChooser(false); }, true)}>{busy ? "Connecting…" : "Create repository and sync"}</Button>
    </DialogContent></Dialog>
    <Dialog open={Boolean(remove)} onOpenChange={open => { if (!open) setRemove(null); }}><DialogContent><DialogTitle>Disconnect GitHub?</DialogTitle><DialogDescription>{remove === "project" ? "This project will stop syncing." : `This connection will be removed and sync will stop for ${remove?.links ?? 0} linked projects.`} Your files and GitHub repositories will remain available.</DialogDescription><div className="flex justify-end gap-2"><Button variant="ghost" disabled={busy} onClick={() => setRemove(null)}>Cancel</Button><Button variant="outline" disabled={busy} onClick={() => void run(async () => { if (remove === "project") await apiClient.post(base, { action: "disconnect" }); else if (remove) await apiClient.delete(`/api/integrations/github/git/accounts/${remove.id}?workspaceId=${workspaceId}`); setRemove(null); })}>Disconnect</Button></div></DialogContent></Dialog>
  </section>;
}
