"use client";
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ConnectionAudience, type Sharing, type SharingMember } from './connection-audience';
import { ChevronDown, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { apiClient } from '@/lib/api/client';
import { authorizeGitHub, GitHubIcon, githubInput, type GitHubConnection } from './github-git-settings';

import { GitHubLinkedProjects } from './github-linked-projects';

const scopes = [
  ['read:user', 'Read profile', 'Identify the connected GitHub account.'],
  ['repo', 'Repositories', 'Access public and private repositories permitted by your account.'],
  ['public_repo', 'Public repositories', 'Work with public repositories only.'],
  ['workflow', 'Workflows', 'Allow changes to GitHub Actions workflow files.'],
  ['gist', 'Gists', 'Read and manage gists.'], ['notifications', 'Notifications', 'Access repository notifications.'],
  ['user:email', 'Email addresses', 'Read your account’s email addresses.'], ['read:org', 'Organizations', 'Read organization membership.'], ['project', 'Projects', 'Access GitHub Projects.'],
] as const;
type Account = GitHubConnection & { enabled: boolean; needsReconnect: boolean; sharing: Sharing; sharedWith: string[] };
export const githubConnectorEvent = 'bump:open-github-connector';
export function openGitHubConnector(connectionId?: string, createForLink = false) { window.dispatchEvent(new CustomEvent(githubConnectorEvent, { detail: { connectionId, createForLink } })); }

export function GitHubApiConnection({ workspaceId, projectId, onChange, initialConnectionId, onCreateClose }: { workspaceId: string; projectId?: string; onChange?: (connected: boolean) => void; initialConnectionId?: string; onCreateClose?: () => void }) {
  const [accounts, setAccounts] = useState<Account[]>();
  const [canCreate, setCanCreate] = useState(false);
  const [members, setMembers] = useState<SharingMember[]>([]);
  const [sharing, setSharing] = useState<Sharing>('private');
  const [people, setPeople] = useState<string[]>([]);
  const [configured, setConfigured] = useState(false);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [canLink, setCanLink] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(Boolean(onCreateClose));
  const [editingId, setEditingId] = useState<string>();
  const [label, setLabel] = useState('My GitHub API');
  const [method, setMethod] = useState('oauth');
  const [token, setToken] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<string[]>(onCreateClose ? ['read:user', 'repo'] : ['read:user', 'repo', 'workflow']);
  const [scopeQuery, setScopeQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const account = accounts?.find(a => a.id === selected);
  const base = '/api/integrations/github/api';
  const returnTo = projectId ? `/projects/${projectId}/builder${onCreateClose ? "" : "?view=connectors"}` : '/settings/connectors?connector=github';
  const load = useCallback(async () => {
    const value = await apiClient.get<{ configured: boolean; canCreate?: boolean; accounts: Account[]; members?: SharingMember[] }>(`${base}/accounts?workspaceId=${workspaceId}`);
    setMembers(value.members || []); setCanCreate(value.canCreate !== false); setAccounts(value.accounts); setConfigured(value.configured);
    if (projectId) { const link = await apiClient.get<{ connectionId: string | null; canLink: boolean }>(`/api/projects/${projectId}/github/api`); setCurrentId(link.connectionId); setCanLink(link.canLink); }
    onChange?.(value.accounts.some(a => a.enabled));
  }, [workspaceId, projectId, onChange]);
  useEffect(() => { setAccounts(undefined); setSelected(initialConnectionId ?? null); void load().catch(reason => setError(reason.message)); }, [load, initialConnectionId]);
  async function run(work: () => Promise<unknown>) { setBusy(true); setError(''); try { await work(); await load(); } catch (reason) { setError((reason as Error).message); } finally { setBusy(false); } }
  const update = (change: Record<string, unknown>) => run(() => apiClient.patch(`${base}/accounts/${account!.id}`, { workspaceId, ...change }));
  function edit(value?: Account) { setSharing(value?.sharing || 'private'); setPeople(value?.sharedWith || []); setEditingId(value?.id); setLabel(value?.label || value?.login || 'My GitHub API'); setMethod(value?.method === 'token' ? 'token' : 'oauth'); setSelectedScopes(value?.scopes.length ? [...new Set(['read:user', ...value.scopes])] : ['read:user', 'repo', 'workflow']); setToken(''); setCreating(true); }
  return <section className="space-y-5 text-sm" aria-label="GitHub API connections">
    {selected && <button type="button" className="text-xs text-fg-muted hover:text-fg" onClick={() => setSelected(null)}>← GitHub API connections</button>}
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-2 p-4"><GitHubIcon /><div className="flex-1"><h3 className="font-semibold">{account ? account.label || account.login : 'GitHub API'}</h3><span className="text-xs text-fg-muted">{account ? !account.enabled ? 'Disabled' : account.needsReconnect ? 'Needs reconnect' : 'Connected · ' + (account.sharing === 'private' ? 'Private' : 'Shared') : accounts?.length ? 'Connected' : 'Not connected'}</span></div>
      <Button size="sm" disabled={busy || (account ? !account.own : !canCreate)} onClick={() => edit(account)}>{account ? 'Reconnect' : 'Connect'}</Button>
      <Popover><PopoverTrigger asChild><Button size="sm" variant="ghost">More options <ChevronDown className="size-3.5" /></Button></PopoverTrigger><PopoverContent align="end" className="space-y-3 text-sm"><a href="https://docs.github.com/en/rest" target="_blank" rel="noreferrer" className="block">GitHub API documentation ↗</a><Link className="block" href={projectId ? `/projects/${projectId}/builder?view=git` : '/settings/git'}>Sync my code</Link>{account?.own && <button type="button" disabled={busy} onClick={() => void update({ enabled: !account.enabled })}>{account.enabled ? 'Disable connection' : 'Enable connection'}</button>}</PopoverContent></Popover>
    </div>
    {error && <p role="alert" className="rounded-lg border border-red-500/30 p-3">{error}</p>}
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-line p-4"><div><h4 className="font-medium">Keep your project’s code in GitHub</h4><p className="mt-1 text-xs text-fg-muted">Use Git settings to export your project and synchronize code changes.</p></div><Button asChild size="sm" variant="outline"><Link href={projectId ? `/projects/${projectId}/builder?view=git` : '/settings/git'}>Sync my code</Link></Button></div>
    {account ? <>
      <details className="rounded-xl border border-line p-4"><summary className="cursor-pointer font-semibold">Details <span className="float-right text-xs font-normal text-fg-muted">{account.login}</span></summary><label className="mt-4 block space-y-2">Display name<input className={githubInput} disabled={!account.own} defaultValue={account.label || account.login} key={account.id + account.label} maxLength={80} onBlur={event => { if (event.target.value.trim() && event.target.value !== account.label) void update({ label: event.target.value }); }} /></label></details>
      <details className="rounded-xl border border-line p-4"><summary className="cursor-pointer font-semibold">Configure connection <span className="float-right text-xs font-normal text-fg-muted">{account.method === 'token' ? 'Personal access token' : 'GitHub'}</span></summary><div className="mt-4 space-y-2"><p className="text-xs text-fg-muted">{account.method === 'token' ? 'Repository selection and permissions are controlled by your token in GitHub.' : 'Permissions granted during GitHub authorization.'}</p>{account.scopes.map(scope => <div key={scope} className="rounded-lg bg-surface-3 p-3"><span className="font-medium">{scopes.find(s => s[0] === scope)?.[1] || scope}</span><code className="block text-xs text-fg-muted">{scope}</code></div>)}<Button size="sm" variant="outline" disabled={!account.own} onClick={() => edit(account)}>{account.method === 'token' ? 'Replace token' : 'Edit permissions and reconnect'}</Button></div></details>
      <details className="rounded-xl border border-line p-4" onToggle={event => { if (event.currentTarget.open) { setSharing(account.sharing || 'private'); setPeople(account.sharedWith || []); } }}>
        <summary className="cursor-pointer font-semibold">Sharing · {account.sharing === 'private' ? 'Private' : 'Shared'}</summary>
        {account.own ? <><ConnectionAudience sharing={sharing} people={people} members={members} onSharing={setSharing} onPeople={setPeople} />
          <Button className="mt-3" size="sm" disabled={busy} onClick={() => void update({ sharing, sharedWith: people })}>Save access</Button></> : <p className="mt-3">The connection owner manages sharing.</p>}
      </details>
      <div className="space-y-3 rounded-xl border border-line bg-surface-2 p-4"><h4 className="font-semibold">Connection settings</h4><div className="flex flex-wrap items-center justify-between gap-4"><div className="max-w-md"><p className="font-medium">Ask before making changes</p><p className="mt-1 text-xs text-fg-muted">Require confirmation before the agent creates issues or pull requests. Reading GitHub data does not require approval.</p></div><select aria-label="GitHub write permission" className={githubInput + ' !w-auto min-w-44'} value={account.allowWrites ? 'allow' : 'ask'} disabled={busy || !account.own} onChange={event => void update({ allowWrites: event.target.value === 'allow' })}><option value="ask">Ask each time</option><option value="allow">Always allow</option></select></div></div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5"><div><h4 className="font-semibold">Linked projects</h4><p className="mt-1 text-xs text-fg-muted">Used in {account.links} project{account.links !== 1 ? 's' : ''}.{projectId && (currentId === account.id ? ' Linked to this project.' : ' Not linked to this project.')}</p></div>{projectId && <Button size="sm" variant="outline" disabled={busy || !canLink || !account.enabled} onClick={() => void run(() => apiClient.put(`/api/projects/${projectId}/github/api`, { connectionId: currentId === account.id ? null : account.id }))}>{currentId === account.id ? 'Unlink project' : 'Use for this project'}</Button>}</div>
      <GitHubLinkedProjects key={account.links} accountId={account.id} workspaceId={workspaceId} kind="api" />
      <div className="border-t border-line pt-5"><h4 className="font-semibold">Delete connection</h4><p className="my-2 text-xs text-fg-muted">Remove the saved credential and its project links. This does not delete GitHub repositories or revoke access granted in GitHub.</p><Button size="sm" variant="outline" disabled={!account.own} onClick={() => setConfirmRemove(true)}>Delete</Button></div>
    </> : <>
      <div><h4 className="font-semibold">Overview</h4><p className="mt-2 text-fg-muted">Connect GitHub to inspect repositories, read issues and pull requests, and let the agent prepare changes with your approval.</p></div>
      <div className="flex items-center justify-between"><h4 className="font-semibold">Connections</h4><Button variant="ghost" size="sm" title={!canCreate ? "Your workspace restricts new GitHub API connections." : undefined} disabled={!canCreate} onClick={() => edit()}><Plus className="size-3.5" />Add connection</Button></div>
      {!accounts ? <p className="text-fg-muted">Loading connections…</p> : !accounts.length ? <div className="flex min-h-48 flex-col items-center justify-center gap-3"><GitHubIcon /><p className="font-medium">No connections yet</p><p className="text-xs text-fg-muted">Connect your GitHub account to use it in your projects.</p></div> : <div className="overflow-x-auto rounded-xl border border-line"><table className="w-full text-left"><thead className="bg-surface-2 text-xs text-fg-muted"><tr>{['Name', 'Visibility', 'Type', 'Projects'].map(label => <th key={label} className="p-3 font-medium">{label}</th>)}</tr></thead><tbody>{accounts.map(a => <tr key={a.id} className="border-t border-line hover:bg-surface-3"><td className="p-3"><button className="text-left font-semibold" onClick={() => setSelected(a.id)}>{a.label || a.login}<span className="mt-1 block text-xs font-normal text-fg-muted">{a.login}{a.own ? ' (you)' : ''}{!a.enabled ? ' · Disabled' : a.needsReconnect ? ' · Needs reconnect' : ''}</span></button></td><td className="p-3 text-xs">{a.sharing === 'private' ? 'Private' : 'Shared'}</td><td className="p-3 text-xs">Agent connector</td><td className="p-3">{a.links}</td></tr>)}</tbody></table></div>}
      <div className="space-y-3"><h4 className="font-semibold">Features</h4><div className="rounded-xl border border-line p-4"><h5 className="font-medium">Agent connector</h5><ul className="mt-3 list-disc space-y-1 pl-4 text-xs text-fg-muted"><li>Uses the account you link to this project for agent requests.</li><li>Reads repositories, issues, pull requests, commits and source files.</li><li>Creates issues and pull requests according to your approval setting.</li></ul></div></div>
    </>}
    <Dialog open={creating} onOpenChange={next => { if (busy) return; if (!next && onCreateClose) onCreateClose(); else setCreating(next); }}><DialogContent className="max-h-[85vh] overflow-auto sm:max-w-xl"><DialogTitle>{account ? 'Reconnect GitHub API' : 'New GitHub API connection'}</DialogTitle><DialogDescription>Choose how to authorize GitHub. Credentials stay encrypted on the server.</DialogDescription>
      <details open className="rounded-xl border border-line p-4"><summary className="cursor-pointer font-semibold">Details</summary><label className="mt-3 block space-y-2 text-sm">Display name<input className={githubInput} value={label} maxLength={80} onChange={event => setLabel(event.target.value)} /></label></details>
      <details open className="rounded-xl border border-line p-4"><summary className="cursor-pointer font-semibold">Configure connection</summary><div className="my-4 flex gap-2"><Button size="sm" variant={method === 'oauth' ? 'secondary' : 'ghost'} onClick={() => setMethod('oauth')}>GitHub</Button><Button size="sm" variant={method === 'token' ? 'secondary' : 'ghost'} onClick={() => setMethod('token')}>Use your own credentials</Button></div>
        {method === 'token' ? <div className="space-y-3"><label className="block space-y-2 text-sm">Personal access token<input className={githubInput} type="password" autoComplete="off" value={token} onChange={event => setToken(event.target.value)} /></label><a href="https://github.com/settings/tokens" target="_blank" rel="noreferrer" className="text-xs text-fg-muted underline">Create a token on GitHub ↗</a><p className="text-xs text-fg-muted">Select only the repositories and permissions you need.</p></div> : <div className="space-y-3"><input aria-label="Search GitHub permissions" placeholder="Search permissions…" className={githubInput} value={scopeQuery} onChange={event => setScopeQuery(event.target.value)} /><div className="max-h-64 space-y-2 overflow-auto">{scopes.filter(s => s.join(' ').toLowerCase().includes(scopeQuery.toLowerCase())).map(([id, name, description]) => <label key={id} className="flex items-start gap-3 rounded-lg bg-surface-3 p-3 text-sm"><input className="mt-1" type="checkbox" checked={selectedScopes.includes(id)} disabled={id === 'read:user'} onChange={event => setSelectedScopes(old => event.target.checked ? [...old, id] : old.filter(s => s !== id))} /><span><span className="font-medium">{name}{id === 'read:user' && <small className="ml-2 text-fg-muted">Required</small>}</span><span className="block text-xs text-fg-muted">{description}</span><code className="text-[11px] text-fg-muted">{id}</code></span></label>)}</div>{!configured && <p className="text-xs text-fg-muted">OAuth is not configured in this environment. You can connect with a personal access token.</p>}</div>}
      </details>
      {!editingId && <details className="rounded-xl border border-line p-4"><summary className="cursor-pointer font-semibold">Sharing · {sharing === 'private' ? 'Private' : 'Shared'}</summary><ConnectionAudience sharing={sharing} people={people} members={members} onSharing={setSharing} onPeople={setPeople} /></details>}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}<div className="sticky bottom-0 border-t border-line bg-surface-2 pt-3"><Button className="w-full" disabled={busy || (!editingId && !canCreate) || !label.trim() || (method === 'oauth' ? !configured : !token.trim())} onClick={() => void run(async () => { if (method === 'oauth') await authorizeGitHub(workspaceId, 'api', returnTo, { label, scopes: selectedScopes, accountId: editingId, sharing, sharedWith: people }); else { await apiClient.post(`${base}/token`, { workspaceId, label, token, accountId: editingId, sharing, sharedWith: people }); setToken(''); setCreating(false); window.dispatchEvent(new Event('bump:github-connector-changed')); onCreateClose?.(); } })}>{busy ? 'Connecting…' : 'Connect'}</Button><p className="mt-2 text-center text-xs text-fg-muted">{method === 'oauth' ? 'You will return here after authorizing on GitHub.' : 'Your token is verified before it is saved.'}</p></div>
    </DialogContent></Dialog>
    <Dialog open={confirmRemove} onOpenChange={setConfirmRemove}><DialogContent><DialogTitle>Delete this GitHub connection?</DialogTitle><DialogDescription>Its credential and links to {account?.links ?? 0} projects will be removed. This cannot be undone.</DialogDescription><Button variant="outline" disabled={busy} onClick={() => void run(async () => { await apiClient.delete(`${base}/accounts/${account!.id}?workspaceId=${workspaceId}`); setConfirmRemove(false); setSelected(null); })}>Delete connection</Button></DialogContent></Dialog>
  </section>;
}

export function GitHubConnectorDialog({ projectId, workspaceId }: { projectId: string; workspaceId: string }) {
  const [open, setOpen] = useState(false);
  const [connectionId, setConnectionId] = useState<string>();
  const [createForLink, setCreateForLink] = useState(false);
  useEffect(() => {
    const listener = (event: Event) => {
      const value = (event as CustomEvent).detail?.connectionId;
      setCreateForLink((event as CustomEvent).detail?.createForLink === true);
      setConnectionId(typeof value === 'string' ? value : undefined);
      setOpen(true);
    };
    window.addEventListener(githubConnectorEvent, listener);
    return () => window.removeEventListener(githubConnectorEvent, listener);
  }, []);
  return <Dialog open={open} onOpenChange={setOpen}><DialogContent className="flex h-[calc(100dvh-2rem)] max-w-5xl flex-col gap-0 overflow-hidden rounded-2xl p-0">
    <DialogTitle className="border-b border-line px-5 py-4 pr-12 text-sm"><span className="font-normal text-fg-muted">Connectors / </span>GitHub API</DialogTitle>
    <DialogDescription className="sr-only">Manage GitHub permissions and linked projects.</DialogDescription>
    <div className="min-h-0 flex-1 overflow-auto p-5">{open && <GitHubApiConnection projectId={projectId} workspaceId={workspaceId} initialConnectionId={connectionId} onCreateClose={createForLink ? () => setOpen(false) : undefined} />}</div>
  </DialogContent></Dialog>;
}
