"use client";
import * as React from "react";
import { apiClient } from "@/lib/api/client";
import {authenticatedBuilderFetch} from '@/lib/api/authenticated-fetch';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
export function PortabilityExport({
  base,
  disabled,
  onQueued,
}: {
  base: string;
  disabled: boolean;
  onQueued: () => void;
}) {
  const [passphrase, setPassphrase] = React.useState(""),
    [review, setReview] = React.useState(false),
    [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState("");
  const operation = React.useRef<string | null>(null),
    context = React.useRef(base);
  context.current = base;
  React.useEffect(() => {
    setPassphrase("");
    setReview(false);
    setError("");
    operation.current = null;
  }, [base, disabled]);
  async function submit() {
    if (busy || disabled) return;
    setBusy(true);
    setError("");
    const target = base;
    try {
      operation.current ??= crypto.randomUUID();
      await apiClient.post(`${base}/operations`, {
        kind: "portability",
        id: operation.current,
        passphrase,
        confirmed: true,
      });
      if (context.current !== target) return;
      setPassphrase("");
      setReview(false);
      operation.current = null;
      onQueued();
    } catch (reason) {
      if (context.current === target)
        setError(
          reason instanceof Error
            ? reason.message
            : "Export could not be queued.",
        );
    } finally {
      if (context.current === target) setBusy(false);
    }
  }
  return (
    <section className="rounded-lg border border-line p-4">
      <h3 className="font-medium">Private portability export</h3>
      <p className="mt-2 text-sm text-fg-muted">
        Owner only. Includes application schema/data and registered account
        documents, including password hashes and linked provider IDs. Excludes
        active sessions, recovery grants, source, functions, jobs, secrets and
        storage files. The archive is encrypted and expires after one hour.
      </p>
      <label className="mt-4 block space-y-2 text-sm">
        <span>Separate export passphrase (16–256 characters)</span>
        <Input
          type="password"
          autoComplete="new-password"
          value={passphrase}
          maxLength={256}
          disabled={disabled || busy}
          onChange={(event) => {
            setPassphrase(event.target.value);
            operation.current = null;
          }}
        />
      </label>
      <p className="mt-2 text-xs text-fg-muted">
        Keep this passphrase in your password manager; it cannot be recovered
        from this screen. Decrypt offline with the supplied Bump portability
        tool.
      </p>
      {error && (
        <p role="alert" className="mt-3 text-sm text-danger-text">
          {error}
        </p>
      )}
      <Button
        className="mt-4"
        variant="secondary"
        disabled={disabled || busy || passphrase.length < 16}
        onClick={() => setReview(true)}
      >
        Review full export
      </Button>
      <Button className="ml-2 mt-4" variant="ghost" disabled={disabled||busy} onClick={()=>{void(async()=>{try{const response=await authenticatedBuilderFetch(`${base}/portability/decrypt-tool`,{cache:'no-store'});if(!response.ok)throw new Error('Could not download the offline tool.');const url=URL.createObjectURL(await response.blob());const link=document.createElement('a');link.href=url;link.download='decrypt-database-portability.mjs';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(reason){setError(reason instanceof Error?reason.message:'Tool download failed.');}})();}}>Download offline tool</Button>
      <p className="mt-3 text-xs text-fg-muted">Run locally: <code>node decrypt-database-portability.mjs archive.bumpdb output.jsonl.gz</code>. The terminal asks for your passphrase without displaying it.</p>
      <ConfirmDialog
        open={review}
        onOpenChange={(open) => !busy && setReview(open)}
        title="Export protected account data?"
        description="This creates an encrypted private copy containing credential hashes and identity records. Keep it and its passphrase private. Normal data exports exclude these fields."
        confirmText="Create encrypted export"
        loading={busy}
        onConfirm={() => void submit()}
      />
    </section>
  );
}
