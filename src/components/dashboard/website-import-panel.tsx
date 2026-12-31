"use client";
import { useEffect, useRef, useState } from 'react';
import { Check, Globe2, Loader2, Search, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { authenticatedBuilderFetch } from '@/lib/api/authenticated-fetch';
import { ApiError } from '@/lib/api/client';
import { WEBSITE_IMPORT_BUSY, type WebsiteDiscovery, type WebsiteImportSelection } from '@/lib/builder/website-import';

const isBusy = (reason: unknown) => reason instanceof ApiError && reason.status === 503 && reason.fields?.code === WEBSITE_IMPORT_BUSY;

export function WebsiteImportPanel({ onImport, onBusy }: { onImport: (selection: WebsiteImportSelection, signal?: AbortSignal) => Promise<void>; onBusy: (busy: boolean) => void }) {
  const [url, setUrl] = useState(''), [permission, setPermission] = useState(false);
  const [discovery, setDiscovery] = useState<WebsiteDiscovery>(), [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [stopped, setStopped] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('websiteImport');
    if (!id || !/^[a-f0-9-]{36}$/.test(id)) return;
    const controller = new AbortController();
    void authenticatedBuilderFetch(`/api/projects/import/websites/${id}`, { signal: controller.signal }).then(async response => {
      const result = await response.json();
      if (!response.ok || result.status !== 'selecting') throw new Error(result.error || 'This page review has expired or finished.');
      setDiscovery(result); setPermission(true);
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, []);
  const working = (value: boolean) => { setBusy(value); onBusy(value); };
  async function discover() {
    setError(''); working(true); setStopped(false);
    request.current = new AbortController();
    try {
      const value = url.trim(), normalized = new URL(/^[a-z][\w+.-]*:/i.test(value) ? value : `https://${value}`);
      const response = await authenticatedBuilderFetch('/api/projects/import/websites/discover', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: normalized.href, permission }), signal: request.current.signal });
      const result = await response.json();
      if (!response.ok) throw new ApiError(result.error || 'Website discovery stopped.', response.status, result.fields);
      setDiscovery(result); setSelected(result.candidates.filter((c: { blocked?: string }) => !c.blocked).slice(0, 1).map((c: { id: string }) => c.id));
    } catch (reason) { setError(reason instanceof Error && reason.name === 'AbortError' ? 'Import cancelled. No more pages will be requested.' : reason instanceof Error ? reason.message : 'Website discovery stopped.'); setStopped(!isBusy(reason)); }
    finally { working(false); }
  }
  async function start() {
    if (!discovery) return;
    working(true); setError('');
    request.current = new AbortController();
    try { await onImport({ id: discovery.id, candidateIds: selected }, request.current.signal); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Import stopped.'); setStopped(!isBusy(reason)); }
    finally { working(false); }
  }
  return <div className="space-y-4">
    {!discovery ? <>
      <label className="block space-y-2 text-sm font-medium"><span>Website URL</span>
        <input value={url} onChange={e => { setUrl(e.target.value); setStopped(false); }} placeholder="https://example.com" autoComplete="url" inputMode="url" maxLength={2048} disabled={busy} className="h-10 w-full rounded-lg border border-line bg-field px-3 outline-none focus-visible:ring-2 focus-visible:ring-brand" />
      </label>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={permission} disabled={busy} onChange={e => setPermission(e.target.checked)} className="mt-1 accent-brand" /><span>I own this website or have permission to recreate it.</span></label>
      <p className="text-xs leading-5 text-fg-muted">We’ll read the public starting page and its permitted page list. You choose which pages to import. Sign-in, payments, databases, and form submissions are not copied.</p>
      <div className="flex justify-end gap-2">{busy && <Button type="button" variant="ghost" size="sm" onClick={() => request.current?.abort()}>Cancel</Button>}
        <Button type="button" size="sm" variant="secondary" disabled={busy || !url.trim() || !permission || stopped} onClick={() => void discover()}>{busy ? <><Loader2 className="size-4 animate-spin" />Reading page list…</> : 'Find pages'}</Button></div>
    </> : <>
      <div className="flex items-center justify-between gap-3"><div className="flex min-w-0 items-center gap-2 text-sm"><Globe2 className="size-4 shrink-0" /><span className="truncate">{new URL(discovery.origin).hostname}</span></div><span className="shrink-0 text-xs text-fg-muted">{selected.length} / 5 pages</span></div>
      <label className="flex items-center gap-2 rounded-lg border border-line bg-field px-3"><Search className="size-4 text-fg-muted" /><input aria-label="Search pages" placeholder="Search pages…" value={query} onChange={e => setQuery(e.target.value)} className="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none" /></label>
      <div className="max-h-64 divide-y divide-line overflow-y-auto rounded-xl border border-line">
        {discovery.candidates.filter(c => `${c.label} ${c.route}`.toLowerCase().includes(query.toLowerCase())).map(c => <label key={c.id} className="flex items-start gap-3 p-3 hover:bg-surface-3">
          <input type="checkbox" className="mt-1 accent-brand" checked={selected.includes(c.id)} disabled={busy || !!c.blocked || selected.length >= 5 && !selected.includes(c.id)} onChange={e => setSelected(current => e.target.checked ? [...current, c.id] : current.filter(id => id !== c.id))} />
          <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{c.label}</span><span className="block break-all text-xs text-fg-muted">{c.route}</span><span className="block text-xs text-fg-muted">{c.blocked || c.source}</span></span>
          {selected.includes(c.id) && <Check className="size-4 shrink-0 text-fg-muted" />}
        </label>)}
      </div>
      <p className="text-xs leading-5 text-fg-muted">Only selected pages will be rebuilt. Shared navigation and styling stay consistent. Blocked pages stop the import; we won’t try to bypass them.</p>
      {discovery.warnings.map(w => <p key={w} className="text-xs text-fg-muted">{w}</p>)}
      <div className="flex justify-between gap-3"><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setDiscovery(undefined); setStopped(false); setError(''); }}>Change website</Button>{busy && <Button type="button" size="sm" variant="ghost" onClick={() => request.current?.abort()}>Cancel</Button>}<Button type="button" size="sm" variant="secondary" disabled={busy || !selected.length || stopped} onClick={() => void start()}>{busy ? <><Loader2 className="size-4 animate-spin" />Preparing selected pages…</> : 'Import selected pages'}</Button></div>
    </>}
    {error && <div role="alert" className="flex items-start gap-2 rounded-lg border border-line p-3 text-sm"><TriangleAlert className="mt-0.5 size-4 shrink-0" /><span>{error}</span></div>}
  </div>;
}
