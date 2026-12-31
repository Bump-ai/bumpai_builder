"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Check, Copy, Mail } from "lucide-react";
import { LogoMark } from "@/components/brand/logo";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/lib/api/client";
import type { Workspace } from "@/types";
import styles from "./workspace-offers.module.css";

const card = "group flex w-full items-center gap-3 rounded-xl border border-line bg-surface-2 px-3 py-2 text-left transition-colors hover:border-brand/60 focus-visible:outline-2 focus-visible:outline-brand";

function InvitePasses({ large = false }: { large?: boolean }) {
  return <span aria-hidden="true" className={`${styles.passes} ${large ? styles.large : ""}`}>
    <span className={styles.front}><LogoMark className="size-[1.2em] text-[#4c3771]" /></span>
  </span>;
}

export function WorkspaceOffers({ workspace, onNavigate }: { workspace: Workspace; onNavigate?: () => void }) {
  const [open, setOpen] = React.useState(false);
  const [url, setUrl] = React.useState("");
  const [error, setError] = React.useState(false);
  const [retry, setRetry] = React.useState(0);
  const [copyState, setCopyState] = React.useState<"idle" | "copied" | "manual">("idle");
  const input = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (!open || url) return;
    let active = true;
    setError(false);
    apiClient.post<{ code: string }>("/api/profiles/referral-link", { workspaceId: workspace.id }).then(({ code }) => {
      if (active) setUrl(new URL("/refer/" + code, window.location.origin).href);
    }, () => { if (active) setError(true); });
    return () => { active = false; };
  }, [open, retry, workspace.id, url]);

  const billing = workspace.role === "owner";
  return <div className="grid shrink-0 gap-1.5 px-2 pb-2">
    <Link href={billing ? `/settings/billing?workspace=${workspace.id}#plan-options` : "/pricing"} onClick={onNavigate} className={card}>
      <span className="flex-1 text-sm font-semibold">{billing ? "Upgrade plan" : "Explore plans"}</span>
      <ArrowRight className="size-4 text-fg-subtle group-hover:text-fg" aria-hidden />
    </Link>
    <Dialog open={open} onOpenChange={value => { setOpen(value); setCopyState("idle"); }}>
      <DialogTrigger asChild><button type="button" className={`${card} ${styles.shareCard}`}>
        <span className="flex-1"><span className="block text-sm font-semibold">Share Bump AI</span>
          <span className="block text-xs text-fg-muted">Earn referral credits</span></span>
        <InvitePasses />
      </button></DialogTrigger>
      <DialogContent className="w-[calc(100%-2rem)] max-w-md gap-4">
        <div className="flex items-center justify-between gap-3 pr-6">
          <DialogTitle className="text-xl sm:text-2xl">Share Bump AI</DialogTitle>
          <InvitePasses large />
        </div>
        <DialogDescription className="leading-relaxed">Invite someone new and earn credits for <strong className="font-medium text-fg">{workspace.name}</strong>.</DialogDescription>
        <dl className="grid grid-cols-2 divide-x divide-line rounded-lg border border-line bg-canvas/40 py-3">
          <div className="flex flex-col-reverse justify-end gap-1 px-3 sm:px-4">
            <dt className="text-xs text-fg-muted">First paid subscription</dt>
            <dd className="text-xl font-semibold tracking-tight">50 <span className="text-sm font-medium">credits</span></dd>
          </div>
          <div className="flex flex-col-reverse justify-end gap-1 px-3 sm:px-4">
            <dt className="text-xs text-fg-muted">Each paid monthly renewal</dt>
            <dd className="text-xl font-semibold tracking-tight">10 <span className="text-sm font-medium">credits</span></dd>
          </div>
        </dl>
        {error ? <div role="alert" className="flex items-center justify-between gap-2 text-sm">Couldn’t load your invite link.
          <Button variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}>Retry</Button></div> :
          <div className="flex min-w-0 gap-2">
            <input ref={input} aria-label="Your referral link" readOnly value={url} placeholder="Loading invite link…"
              onFocus={event => event.target.select()} className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-2.5 text-sm outline-none focus-visible:border-brand focus-visible:ring-1 focus-visible:ring-brand" />
            <Button disabled={!url} onClick={async () => {
              try { await navigator.clipboard.writeText(url); setCopyState("copied"); }
              catch { input.current?.focus(); input.current?.select(); setCopyState("manual"); }
            }}>{copyState === "copied" ? <Check /> : <Copy />}{copyState === "copied" ? "Copied" : "Copy link"}</Button>
          </div>}
        <span role="status" className={copyState === "manual" ? "text-xs text-fg-muted" : "sr-only"}>
          {copyState === "manual" ? "Your link is selected. Copy it to share." : copyState === "copied" ? "Invite link copied." : ""}
        </span>
        {url && <a className="inline-flex w-fit items-center gap-2 text-sm text-fg-muted hover:text-fg" href={`mailto:?subject=Try%20Bump%20AI&body=${encodeURIComponent(url)}`}><Mail className="size-4" />Share by email</a>}
      </DialogContent>
    </Dialog>
  </div>;
}
