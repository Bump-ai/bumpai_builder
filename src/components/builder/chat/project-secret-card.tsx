"use client";

import * as React from "react";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiClient } from "@/lib/api/client";
import type { ProjectSecretRequest } from "@/lib/builder/secret-request";

export function ProjectSecretCard({ projectId, request, canManage }: {
  projectId: string;
  request: ProjectSecretRequest;
  canManage: boolean;
}) {
  const input = React.useRef<HTMLInputElement>(null);
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [stale, setStale] = React.useState(false);
  const [error, setError] = React.useState("");
  const { name, expectedRevision } = request;
  const replacing = expectedRevision > 0;
  const endpoint = `/api/projects/${encodeURIComponent(projectId)}/database/secrets`;

  async function openForm() {
    if (busy || !canManage) return;
    setBusy(true);
    setError("");
    try {
      const { secrets } = await apiClient.get<{ secrets: { name: string; revision: number }[] }>(endpoint);
      const current = secrets.find(item => item.name === name);
      if ((current?.revision ?? 0) !== expectedRevision) setStale(true);
      else setOpen(true);
    } catch {
      setError("Couldn’t check this secret. Try again or open Settings → Secrets.");
    } finally {
      setBusy(false);
    }
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canManage || !input.current?.value) return;
    const field = input.current;
    const value = field.value;
    setBusy(true);
    setError("");
    try {
      await apiClient.post(endpoint, { name, value, expectedRevision });
      setSaved(true);
      setOpen(false);
    } catch {
      setError("Couldn’t save this secret. If it changed since this request, manage it in Settings → Secrets.");
    } finally {
      field.value = "";
      setBusy(false);
    }
  }

  return (
    <section className="space-y-2 rounded-xl border border-line bg-surface-1 p-3 text-sm">
      <p className="flex items-center gap-2 font-medium"><Lock className="size-3.5" aria-hidden />{replacing ? "Replace project secret" : "Add project secret"}</p>
      <p className="break-all font-mono text-xs">{name}</p>
      {saved ? <p role="status" className="text-xs text-fg-muted">Secret saved. Tell Bump to continue when you’re ready.</p>
        : !canManage ? <p className="text-xs text-fg-muted">Only the project owner can provide this value.</p>
        : stale ? <p role="status" className="text-xs text-fg-muted">This secret changed after the request. To make another change, use Settings → Secrets.</p>
        : open ? (
          <form onSubmit={save} className="space-y-2">
            <p className="text-xs text-fg-muted">This value goes to the project vault. {replacing && "Replacing it requires reviewing its Function grants again."}</p>
            <Input ref={input} type="password" aria-label={`Value for ${name}`} autoComplete="new-password" required maxLength={4096} disabled={busy} />
            {error && <p role="alert" className="text-xs text-danger-text">{error}</p>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" loading={busy}>{replacing ? "Replace secret" : "Save secret"}</Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setOpen(false); setError(""); }}>Skip</Button>
            </div>
          </form>
        ) : <Button type="button" size="sm" variant="secondary" loading={busy} onClick={() => void openForm()}>Enter securely</Button>}
      {!open && error && <p role="alert" className="text-xs text-danger-text">{error}</p>}
    </section>
  );
}
