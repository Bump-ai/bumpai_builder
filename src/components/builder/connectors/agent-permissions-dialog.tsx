"use client";

import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { apiClient } from '@/lib/api/client';
import { agentPermissionsPath, cloudPermissions, projectPermissions, type AgentPermissionChoice, type AgentPermissions } from '@/lib/builder/agent-permissions';

const field = 'h-9 min-w-36 rounded-lg border border-line bg-surface-3 py-1 pl-3 pr-7 text-sm text-fg';

export function AgentPermissionsDialog({ workspaceId, open, onClose }: { workspaceId: string; open: boolean; onClose: () => void }) {
  const [settings, setSettings] = useState<AgentPermissions>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const path = agentPermissionsPath(workspaceId);
  useEffect(() => {
    if (!open) return;
    setSettings(undefined); setError('');
    const controller = new AbortController();
    void apiClient.get<AgentPermissions>(path, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setSettings(value);
    }, reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [open, path]);

  async function update(changes: Partial<AgentPermissions>) {
    setBusy(true); setError('');
    try { setSettings(await apiClient.patch<AgentPermissions>(path, changes)); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }

  const row = ({ key, title, description }: typeof projectPermissions[number] | typeof cloudPermissions[number]) =>
    <label key={key} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
      <span className="min-w-0 flex-1 basis-60"><span className="block text-sm font-semibold">{title}</span><span className="mt-1 block text-sm text-fg-muted">{description}</span></span>
      <select aria-label={title} className={field} disabled={busy} value={settings?.[key]} onChange={event => void update({ [key]: event.target.value as AgentPermissionChoice })}>
        <option value="ask">Ask each time</option><option value="allow">Always allow</option>
      </select>
    </label>;
  const cloud = settings && (cloudPermissions.every(item => settings[item.key] === 'ask') ? 'ask' : cloudPermissions.every(item => settings[item.key] === 'allow') ? 'allow' : 'mixed');

  return <Dialog open={open} onOpenChange={next => { if (!next && !busy) onClose(); }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-3xl gap-0 overflow-auto p-0">
      <header className="border-b border-line p-5 pr-12"><DialogTitle>Agent permissions</DialogTitle><DialogDescription className="mt-1">Set when the Builder asks for your approval in this workspace.</DialogDescription></header>
      <div className="space-y-5 p-5">
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        {!settings && !error && <p role="status" className="text-sm text-fg-muted">Loading permissions…</p>}
        {settings && <>
          <section aria-label="Projects" className="divide-y divide-line rounded-xl border border-line">{projectPermissions.map(row)}</section>
          <section className="space-y-2"><h3 className="text-sm font-semibold">Cloud</h3>
            <div className="divide-y divide-line rounded-xl border border-line">
              <label className="flex flex-wrap items-center justify-between gap-3 bg-surface-3/40 px-4 py-3.5">
                <span><span className="block text-sm font-semibold">Manage all permissions</span><span className="mt-1 block text-sm text-fg-muted">Set the same choice for all Cloud actions.</span></span>
                <select aria-label="Manage all permissions" className={field} disabled={busy} value={cloud} onChange={event => {
                  const value = event.target.value as AgentPermissionChoice;
                  void update(Object.fromEntries(cloudPermissions.map(item => [item.key, value])));
                }}><option value="mixed" disabled>Mixed</option><option value="ask">Ask each time</option><option value="allow">Always allow</option></select>
              </label>
              {cloudPermissions.map(row)}
            </div>
          </section>
        </>}
      </div>
    </DialogContent>
  </Dialog>;
}
