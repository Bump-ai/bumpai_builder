'use client';

import { useEffect, useState } from 'react';
import { SiShopify } from 'react-icons/si';
import { Button } from '@/components/ui/button';
import { apiClient } from '@/lib/api/client';

type Installation = { name?: string; domain: string; csrf: string; suggestedProjectId?: string; projects: { id: string; name: string }[] };
export function ShopifyInstallPage() {
  const [data, setData] = useState<Installation>();
  const [projectId, setProjectId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const endpoint = '/api/integrations/shopify/connection';
  async function load() {
    setError(''); setBusy(true);
    try {
      const result = await apiClient.get<Installation>(endpoint);
      setData(result); setProjectId(result.suggestedProjectId || (result.projects.length === 1 ? result.projects[0].id : ''));
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, []);
  async function connect(event: React.FormEvent) {
    event.preventDefault(); if (!data) return;
    setBusy(true); setError('');
    try {
      const result = await apiClient.post<{ projectId: string }>(endpoint, { projectId, csrf: data.csrf });
      window.location.assign('/projects/' + encodeURIComponent(result.projectId) + '/builder?shopify=connected');
    } catch (reason) { setError((reason as Error).message); setBusy(false); }
  }
  return <main className="grid min-h-dvh place-items-center bg-surface-1 p-6 text-fg">
    <section className="w-full max-w-lg space-y-5 rounded-2xl border border-line bg-surface-2 p-6">
      <SiShopify aria-hidden="true" className="size-9 text-[#79ad38]" />
      <h1 className="text-2xl font-semibold">Connect Shopify to Bump AI</h1>
      {data ? <>
        <div><p className="font-medium">{data.name || 'Your Shopify store'}</p><p className="break-all text-sm text-fg-muted">{data.domain}</p></div>
        <p className="text-sm text-fg-muted">Shopify authorization is complete. Choose the Bump project that should use this store. Product changes are shared with other storefronts connected to the same store.</p>
        {data.projects.length ? <form onSubmit={connect} className="space-y-4">
          <label className="block space-y-2 text-sm"><span>Project</span>
            <select required value={projectId} disabled={busy || Boolean(data.suggestedProjectId)} onChange={event => setProjectId(event.target.value)} className="h-11 w-full rounded-lg border border-line bg-surface-1 px-3">
              <option value="">Choose a project</option>{data.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </label>
          <Button type="submit" disabled={busy || !projectId} className="w-full">{busy ? 'Connecting…' : 'Connect store'}</Button>
        </form> : <div className="space-y-3 text-sm"><p>No eligible projects found. Create a project in Bump, then return here and refresh. You must be its owner or an admin.</p><Button asChild variant="outline"><a href="/dashboard" target="_blank" rel="noreferrer">Open Bump dashboard</a></Button></div>}
      </> : !error && <p role="status" className="text-sm text-fg-muted">Checking your Shopify authorization…</p>}
      {error && <p role="alert" className="rounded-lg border border-danger-text/30 p-3 text-sm text-danger-text">{error}</p>}
      {error && <Button asChild variant="outline"><a href="/api/integrations/shopify/start">Restart in Shopify</a></Button>}
      <div className="flex items-center justify-between text-sm"><a href="/dashboard" className="underline">Back to Bump</a><Button variant="ghost" disabled={busy} onClick={() => void load()}>Refresh</Button></div>
    </section>
  </main>;
}
