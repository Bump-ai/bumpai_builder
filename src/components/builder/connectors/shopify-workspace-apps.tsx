"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiClient } from "@/lib/api/client";

type StoreApp = { domain: string; clientId: string };

export function ShopifyStoreAppForm({ endpoint, domain = "", clientId, onSaved, onCancel }: {
  endpoint: string;
  domain?: string;
  clientId?: string;
  onSaved: (app: StoreApp) => void;
  onCancel: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    setSaving(true);
    setError("");
    try {
      const saved = await apiClient.post<StoreApp>(endpoint, {
        domain: values.get("domain"), clientId: values.get("clientId"), clientSecret: values.get("clientSecret"),
      });
      form.reset();
      onSaved(saved);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return <form onSubmit={save} className="grid gap-3" autoComplete="off">
    <label className="grid gap-1 text-sm">Store address
      <Input name="domain" placeholder="your-store.myshopify.com" defaultValue={domain} readOnly={Boolean(clientId)} required maxLength={80} autoCapitalize="none" spellCheck={false} />
    </label>
    <label className="grid gap-1 text-sm">Client ID
      <Input name="clientId" defaultValue={clientId} required maxLength={128} spellCheck={false} />
    </label>
    <label className="grid gap-1 text-sm">Client secret
      <Input name="clientSecret" type="password" autoComplete="new-password" required maxLength={256} />
    </label>
    {clientId && <p className="text-xs text-fg-muted">If the Client ID changes, disconnect and reconnect projects that use the previous app.</p>}
    {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
    <div className="flex justify-end gap-2">
      <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>Cancel</Button>
      <Button type="submit" size="sm" disabled={saving}>{saving ? "Saving…" : "Save store app"}</Button>
    </div>
  </form>;
}

export function ShopifyWorkspaceApps({ endpoint }: { endpoint: string }) {
  const [apps, setApps] = useState<StoreApp[]>();
  const [draft, setDraft] = useState<StoreApp>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void apiClient.get<StoreApp[]>(endpoint, { signal: controller.signal }).then(
      rows => { if (!controller.signal.aborted) setApps(rows); },
      reason => { if (!controller.signal.aborted) setError(reason.message); },
    );
    return () => controller.abort();
  }, [endpoint]);

  function storeSaved(saved: StoreApp) {
    setApps(current => [...(current ?? []).filter(app => app.domain !== saved.domain), saved].sort((a, b) => a.domain.localeCompare(b.domain)));
    setDraft(undefined);
    setNotice(`${saved.domain} was saved. Open your project and authorize the store in Shopify.`);
  }

  return <section className="space-y-4 rounded-xl border border-line p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 className="text-sm font-semibold">Shopify stores</h3>
        <p className="mt-1 text-sm text-fg-muted">Save a custom app created in your store’s Shopify organization. Authorize it separately in each Bump project.</p>
        <a className="text-sm font-medium text-brand-text underline" href="/docs/connect-shopify" target="_blank" rel="noreferrer">Open the Shopify setup guide</a>
      </div>
      {!draft && <Button type="button" variant="outline" size="sm" disabled={!apps} onClick={() => { setNotice(""); setDraft({ domain: "", clientId: "" }); }}>Add store app</Button>}
    </div>
    {apps?.length === 0 && !draft && <p className="text-sm text-fg-muted">No store apps saved.</p>}
    {apps?.map(app => <div key={app.domain} className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
      <span className="break-all text-sm font-medium">{app.domain}</span>
      <Button type="button" size="sm" variant="ghost" disabled={Boolean(draft)} onClick={() => { setNotice(""); setDraft(app); }}>Update credentials</Button>
    </div>)}
    {draft && <div className="border-t border-line pt-4">
      <ShopifyStoreAppForm endpoint={endpoint} domain={draft.domain} clientId={draft.clientId || undefined} onSaved={storeSaved} onCancel={() => setDraft(undefined)} />
    </div>}
    {notice && <p role="status" className="text-sm text-fg-muted">{notice}</p>}
    {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
  </section>;
}
