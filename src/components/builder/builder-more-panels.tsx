"use client";

import * as React from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/lib/api/client";
import { stripeProjectPath, type StripeState } from "@/lib/builder/stripe-payments";
import type { PublishState } from "@/types";
import { ProjectSecrets } from "./data/project-secrets";
import { CustomDomainView } from "./publish/publish-dialog";

export function MorePanel({ title, description, action, children }: {
  title?: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6">
        {title && (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-fg">{title}</h2>
              {description && <p className="mt-1 break-words text-sm text-fg-muted">{description}</p>}
            </div>
            {action}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

export function BuilderDomains({ publish, canPublish, onPublish, onAdd, onRemove, onCheckStatus }: {
  publish: PublishState;
  canPublish: boolean;
  onPublish: () => void;
  onAdd: (name: string) => Promise<void>;
  onRemove: () => Promise<void>;
  onCheckStatus: () => Promise<void>;
}) {
  const [input, setInput] = React.useState("");
  const published = publish.isPublished;

  return (
    <MorePanel title="Domains" description="Publish your project to a custom domain.">
      <section aria-labelledby="builder-domain-connect" className="space-y-3 rounded-xl border border-line p-4">
        <h3 id="builder-domain-connect" className="text-sm font-semibold">Connect a domain you own</h3>
        <CustomDomainView domain={publish.customDomain} domainInput={input} setDomainInput={setInput}
          onAdd={async () => { await onAdd(input.trim().toLowerCase()); setInput(""); }}
          onRemove={onRemove} onCheckStatus={onCheckStatus}
          canManage={canPublish && (published || !!publish.customDomain)} />
        {!published && !publish.customDomain && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
            <p className="text-sm text-fg-muted">Publish this project before connecting a custom domain.</p>
            {canPublish && <Button size="sm" onClick={onPublish}>Publish</Button>}
          </div>
        )}
      </section>
      {published && publish.publishedUrl && (
        <section aria-labelledby="builder-published-address" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-4">
          <div className="min-w-0 space-y-1">
            <h3 id="builder-published-address" className="text-sm font-semibold">Published address</h3>
            <a href={publish.publishedUrl} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1.5 text-sm text-brand hover:underline">
              <span className="truncate">{publish.publishedUrl}</span><ExternalLink className="size-3 shrink-0" aria-hidden />
            </a>
          </div>
          {canPublish && <Button variant="secondary" size="sm" onClick={onPublish}>Manage address</Button>}
        </section>
      )}
    </MorePanel>
  );
}

export function BuilderSecrets({ projectId, onOpenPayments }: { projectId: string; onOpenPayments: () => void }) {
  const base = `/api/projects/${encodeURIComponent(projectId)}/database`;
  const [attempt, setAttempt] = React.useState(0);
  const [access, setAccess] = React.useState<{ attempt: number; base: string; canManage?: boolean }>();
  const [stripe, setStripe] = React.useState<{ projectId: string; state: StripeState }>();

  React.useEffect(() => {
    let active = true;
    void apiClient.get<{ canManageSecrets: boolean }>(`${base}/status`).then(
      result => { if (active) setAccess({ attempt, base, canManage: result.canManageSecrets === true }); },
      () => { if (active) setAccess({ attempt, base }); },
    );
    return () => { active = false; };
  }, [base, attempt]);

  const current = access?.base === base && access.attempt === attempt ? access : undefined;
  const canManage = current?.canManage === true;
  React.useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    void apiClient.get<StripeState>(stripeProjectPath(projectId), { signal: controller.signal }).then(state => {
      if (!controller.signal.aborted) setStripe({ projectId, state });
    }, () => { if (!controller.signal.aborted) setStripe(undefined); });
    return () => controller.abort();
  }, [canManage, projectId]);
  const state = stripe?.projectId === projectId && stripe.state.canManage ? stripe.state : undefined;
  const managedStripe = (["test", "live"] as const).flatMap(mode => state?.[mode] ? [{
    mode, name: mode === "test" ? "STRIPE_SECRET_KEY" : "STRIPE_LIVE_SECRET_KEY", createdAt: state[mode].connectedAt,
  }] : []);
  return (
    <MorePanel title={current?.canManage ? undefined : "Secrets"}>
      {!current ? <p role="status" className="text-sm text-fg-muted">Checking access…</p>
        : current.canManage === undefined ? (
          <div className="flex flex-wrap items-center gap-3">
            <p role="alert" className="text-sm text-fg-muted">Couldn’t check access to project secrets.</p>
            <Button variant="secondary" size="sm" onClick={() => setAttempt(value => value + 1)}>Try again</Button>
          </div>
        ) : <ProjectSecrets base={base} canManage={current.canManage} headingLevel={2} managedStripe={managedStripe} onOpenPayments={onOpenPayments} />}
    </MorePanel>
  );
}
