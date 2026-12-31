"use client";

import * as React from "react";
import { AlertCircle, ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronDown, Database, ExternalLink, Globe2, Layers, LockKeyhole, RefreshCw, Sparkles } from "lucide-react";
import type { SupabaseProjectState } from "@/types/supabase";
import type { SupabaseDataInstallationStatus } from "@/types/supabase-data";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Tag } from "@/components/ui/tag";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { DEFAULT_DATA_SETUP, dataSetupStorageKey, hasFreshDataSetupProof, isVerifiedDataSetup, parseDataSetupDraft, type DataSetupConfig, type DataSetupDraft, type DataSetupStep } from "./data-setup-state";

export type { DataSetupConfig } from "./data-setup-state";

export interface DataSetupProps {
  projectId: string;
  connection: SupabaseProjectState | null;
  installation: SupabaseDataInstallationStatus | null;
  loading: boolean;
  isGenerating: boolean;
  generationError?: string | null;
  generationDisabledReason?: string | null;
  connectionContent: React.ReactNode;
  onGenerate: (config: DataSetupConfig) => boolean;
  onRefresh: () => void;
  onPreview: () => void;
  onManage: () => void;
  onPublish?: () => void;
  canPublish?: boolean;
}

const ACCESS_CHOICES = [
  { value: "auto", label: "Let Bump decide", description: "Use your app to choose access. Personal information stays private; clearly public content can be shared.", icon: Sparkles },
  { value: "private", label: "Private per user", description: "Each signed-in user can view and change only their own records.", icon: LockKeyhole },
  { value: "public_read", label: "Public content", description: "Anyone can read. Signed-in users can change only records they own.", icon: Globe2 },
  { value: "mixed", label: "A mix of both", description: "Keep personal records private and let anyone read your public content.", icon: Layers },
] as const;

const STEPS = ["Connect Supabase", "Choose data", "Update app", "Test & finish"] as const;

export function DataSetup(props: DataSetupProps) {
  return <DataSetupContent key={props.projectId} {...props} />;
}

function DataSetupContent({ projectId, connection, installation, loading, isGenerating, generationError, generationDisabledReason, connectionContent, onGenerate, onRefresh, onPreview, onManage, onPublish, canPublish = false }: DataSetupProps) {
  const [draft, setDraft] = React.useState<DataSetupDraft>(DEFAULT_DATA_SETUP);
  const [restored, setRestored] = React.useState(false);
  const [localError, setLocalError] = React.useState<string | null>(null);
  const [ignoredGenerationError, setIgnoredGenerationError] = React.useState<string | null>(null);
  const [controlsOpen, setControlsOpen] = React.useState(false);
  const draftRef = React.useRef<DataSetupDraft>(DEFAULT_DATA_SETUP);
  const restoredDraftRef = React.useRef(false);
  const settledRef = React.useRef(false);
  const previouslyConnectedRef = React.useRef(false);
  const focusStepRef = React.useRef(false);
  const refreshRef = React.useRef(onRefresh);
  const statusPollRef = React.useRef({ request: 0, attempts: 0 });
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const id = React.useId();
  const connected = Boolean(connection?.connection && connection.status === "connected");
  const ready = isVerifiedDataSetup(installation);
  const ownBuildRunning = isGenerating && Boolean(draft.pending && !draft.pending.failed);
  const step: DataSetupStep = ownBuildRunning ? 3 : !connected ? 1 : draft.step;
  const activeGenerationError = generationError && generationError !== ignoredGenerationError ? generationError : null;
  const canGenerate = connected && Boolean(connection?.canManage) && Boolean(installation) && installation?.status !== "unavailable" && !loading && !isGenerating && !generationDisabledReason;

  const save = React.useCallback((update: DataSetupDraft | ((current: DataSetupDraft) => DataSetupDraft)) => {
    const next = typeof update === "function" ? update(draftRef.current) : update;
    draftRef.current = next;
    setDraft(next);
    try { window.sessionStorage.setItem(dataSetupStorageKey(projectId), JSON.stringify(next)); } catch { /* The setup still works when browser storage is unavailable. */ }
  }, [projectId]);

  React.useEffect(() => {
    let stored: DataSetupDraft | null = null;
    try { stored = parseDataSetupDraft(window.sessionStorage.getItem(dataSetupStorageKey(projectId))); } catch { /* Start with safe defaults. */ }
    restoredDraftRef.current = Boolean(stored);
    draftRef.current = stored ?? DEFAULT_DATA_SETUP;
    setDraft(draftRef.current);
    setControlsOpen(Boolean(stored && (stored.description.trim() || stored.accessMode !== "auto")));
    setRestored(true);
  }, [projectId]);

  React.useEffect(() => {
    if (!generationError && ignoredGenerationError) setIgnoredGenerationError(null);
  }, [generationError, ignoredGenerationError]);

  React.useEffect(() => { refreshRef.current = onRefresh; }, [onRefresh]);

  React.useEffect(() => {
    const current = draftRef.current;
    if (restored && activeGenerationError && current.pending && !current.pending.failed) {
      save({ ...current, step: 3, pending: { ...current.pending, failed: true } });
    }
  }, [restored, activeGenerationError, draft.pending?.requestedAt, save]);

  React.useEffect(() => {
    if (!restored || loading || !connection) return;
    const current = draftRef.current;
    if (!connected) {
      previouslyConnectedRef.current = false;
      if (current.step !== 1) save({ ...current, step: 1 });
      return;
    }
    if (isGenerating && current.pending && !current.pending.failed) {
      if (current.step !== 3) save({ ...current, step: 3 });
      previouslyConnectedRef.current = true;
      settledRef.current = true;
      return;
    }
    if (current.pending) {
      if (current.pending.failed) {
        if (current.step === 4) save({ ...current, step: 3 });
      } else if (hasFreshDataSetupProof(current.pending, installation) && !activeGenerationError) {
        focusStepRef.current = true;
        save({ ...current, pending: null, step: 4 });
      } else if (current.step !== 3) save({ ...current, step: 3 });
      previouslyConnectedRef.current = true;
      settledRef.current = true;
      return;
    }
    if (!settledRef.current || !previouslyConnectedRef.current) {
      const nextStep = !restoredDraftRef.current || current.step === 1 ? ready ? 4 : 2 : current.step === 4 && !ready ? 3 : current.step;
      settledRef.current = true;
      previouslyConnectedRef.current = true;
      if (nextStep !== current.step) save({ ...current, step: nextStep });
    } else if (current.step === 4 && !ready) save({ ...current, step: 3 });
  }, [restored, loading, connection, connected, installation, ready, isGenerating, activeGenerationError, draft.step, draft.pending, save]);

  React.useEffect(() => {
    const request = draft.pending?.requestedAt ?? 0;
    if (statusPollRef.current.request !== request) statusPollRef.current = { request, attempts: 0 };
    if (!request || draft.pending?.failed || !connected || isGenerating || loading || activeGenerationError || statusPollRef.current.attempts >= 5) return;
    // The saved manifest can become available just after the build ends. Retry
    // status reads briefly, then leave a manual check for a persistent failure.
    const timer = window.setTimeout(() => {
      statusPollRef.current.attempts += 1;
      refreshRef.current();
    }, Math.min(1500 * 2 ** statusPollRef.current.attempts, 8000));
    return () => window.clearTimeout(timer);
  }, [draft.pending?.requestedAt, draft.pending?.failed, connected, isGenerating, loading, activeGenerationError, installation]);

  React.useEffect(() => {
    if (focusStepRef.current && headingRef.current?.getClientRects().length) {
      headingRef.current.focus();
      focusStepRef.current = false;
    }
  }, [step, draft.pending, restored, loading]);

  const goTo = (next: DataSetupStep, clearPending = false) => {
    if (isGenerating && draftRef.current.pending && !draftRef.current.pending.failed) return;
    setLocalError(null);
    focusStepRef.current = true;
    save((current) => ({ ...current, step: next, pending: clearPending && !current.pending?.failed ? null : current.pending }));
  };

  const review = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    goTo(3);
  };

  const generate = () => {
    if (!canGenerate || !installation) return;
    const config: DataSetupConfig = {
      description: draft.description.trim(),
      accessMode: draft.accessMode,
      copyExamples: draft.accessMode !== "private" && draft.copyExamples,
    };
    setLocalError(null);
    try {
      if (!onGenerate(config)) {
        setLocalError("The update could not start. Check the build status and try again.");
        return;
      }
      setIgnoredGenerationError(generationError ?? null);
      focusStepRef.current = true;
      save((current) => ({ ...current, ...config, step: 3, pending: { requestedAt: Date.now(), baselineStatus: installation.status, baselineRevision: installation.buildRevision ?? null, failed: false } }));
    } catch {
      setLocalError("The update could not start. Please try again.");
    }
  };

  if (!restored || !connection && loading) return <div role="status" className="flex items-center justify-center gap-2 py-12 text-sm text-fg-muted"><Spinner />Loading data setup…</div>;

  const access = ACCESS_CHOICES.find((choice) => choice.value === draft.accessMode)!;
  const complete = [connected, connected && step > 2, ready && !draft.pending && step === 4, false];

  return (
    <div className="@container/setup flex min-w-0 flex-col gap-6">
      <ol aria-label="Data setup steps" className="grid grid-cols-2 gap-x-4 gap-y-4 rounded-lg border border-line bg-surface-1 p-4 @[52rem]/setup:grid-cols-4">
        {STEPS.map((label, index) => <li key={label} aria-current={step === index + 1 ? "step" : undefined} className="flex min-w-0 items-start gap-2.5">
          <span aria-hidden className={cn("grid size-6 shrink-0 place-items-center rounded-full border text-xs font-medium", complete[index] ? "border-brand bg-brand-soft text-brand-text" : step === index + 1 ? "border-line-strong bg-surface-3 text-fg" : "border-line text-fg-subtle")}>{complete[index] ? <Check className="size-3.5" /> : index + 1}</span>
          <span className={cn("min-w-0 pt-0.5 text-xs leading-relaxed", step === index + 1 ? "font-semibold text-fg" : "text-fg-muted")}>{label}{complete[index] && <span className="sr-only">, complete</span>}</span>
        </li>)}
      </ol>

      <div className="min-w-0 max-w-4xl space-y-5">
        <div>
          <p className="mb-1 text-xs font-medium text-fg-subtle">Step {step} of 4</p>
          <h3 ref={headingRef} tabIndex={-1} className="text-lg font-semibold tracking-tight text-fg outline-none">{step === 1 ? "Connect Supabase" : step === 2 ? "Let Bump set up your data" : step === 3 ? "Update your app" : "Test & finish"}</h3>
          <p className="mt-1 text-sm leading-relaxed text-fg-muted">{step === 1 ? "Choose the database your app will use." : step === 2 ? "Bump uses your app and original brief to work out what needs to be saved, who can access it and where sign-in is needed." : step === 3 ? "Review your setup, then let Bump connect your app to its database." : "Try a real record in your app before publishing the changes."}</p>
        </div>

        {localError && <SetupError>{localError}</SetupError>}
        {isGenerating && !ownBuildRunning && <p role="status" className="flex items-start gap-2 text-xs leading-relaxed text-fg-muted"><Spinner className="shrink-0" />An app build is running. You can review your choices and generate the backend after it finishes.</p>}

        {step === 1 && <>
          {connectionContent}
          <div className="flex justify-end border-t border-line pt-4"><Button onClick={() => goTo(2)} disabled={!connected || loading}>Choose data <ArrowRight /></Button></div>
        </>}

        {step === 2 && <form onSubmit={review} className="space-y-5">
          <div className="flex items-start gap-3 rounded-lg border border-line bg-surface-1 p-4"><Sparkles className="mt-0.5 size-5 shrink-0 text-brand-text" /><div><p className="text-sm font-medium text-fg">Built around your app</p><p className="mt-1 text-xs leading-relaxed text-fg-muted">Your pages, forms and buttons guide the setup. You can continue with the automatic choices or add instructions below.</p></div></div>
          <details open={controlsOpen} onToggle={(event) => setControlsOpen(event.currentTarget.open)} className="group min-w-0 rounded-lg border border-line bg-surface-1">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-4 text-sm font-medium text-fg [&::-webkit-details-marker]:hidden"><span>More control <span className="font-normal text-fg-subtle">(optional)</span></span><ChevronDown className="size-4 shrink-0 text-fg-subtle transition-transform group-open:rotate-180" /></summary>
            <div className="space-y-5 border-t border-line p-4">
              <div className="space-y-2">
                <Label htmlFor={`${id}-description`}>What should your app save? <span className="font-normal text-fg-subtle">(optional)</span></Label>
                <Textarea id={`${id}-description`} value={draft.description} onChange={(event) => save((current) => ({ ...current, description: event.target.value }))} placeholder="Add anything extra, for example: keep each person's notes private." maxLength={2000} rows={3} aria-describedby={`${id}-description-help`} />
                <p id={`${id}-description-help`} className="text-xs leading-relaxed text-fg-subtle">Leave this blank to use your app and original brief. Add preferences here, without customer records or account details.</p>
              </div>
              <fieldset className="min-w-0 space-y-3">
                <legend className="mb-2 text-sm font-medium text-fg">Who can access this data?</legend>
                <div className="grid min-w-0 gap-3 @[42rem]/setup:grid-cols-2">
                  {ACCESS_CHOICES.map(({ value, label, description, icon: Icon }) => <label key={value} className={cn("flex min-w-0 cursor-pointer items-start gap-3 rounded-md border p-4", draft.accessMode === value ? "border-brand bg-surface-2" : "border-line bg-surface-1")}>
                    <input type="radio" name={`${id}-access`} value={value} checked={draft.accessMode === value} onChange={() => save((current) => ({ ...current, accessMode: value, copyExamples: value === "private" ? false : current.copyExamples }))} className="mt-1 accent-brand" />
                    <span className="min-w-0 flex-1"><span className="flex items-center gap-2 text-sm font-medium text-fg"><Icon className="size-4 shrink-0" />{label}</span><span className="mt-1 block text-xs leading-relaxed text-fg-muted">{description}</span></span>
                  </label>)}
                </div>
              </fieldset>
            </div>
          </details>
          {draft.accessMode !== "private" && <div className="flex items-start gap-3 rounded-md border border-line bg-surface-1 p-4">
            <Checkbox id={`${id}-examples`} checked={draft.copyExamples} onCheckedChange={(checked) => save((current) => ({ ...current, copyExamples: checked === true }))} className="mt-0.5" />
            <div className="min-w-0"><Label htmlFor={`${id}-examples`}>Copy sample content from public pages</Label><p className="mt-1 text-xs leading-relaxed text-fg-muted">Keep examples already shown on public pages. New tables start empty unless you select this. Personal records and example accounts are never copied.</p></div>
          </div>}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4"><Button type="button" variant="ghost" onClick={() => goTo(1)}><ArrowLeft /> Connection</Button><Button type="submit" disabled={loading || !connected}>Review setup <ArrowRight /></Button></div>
        </form>}

        {step === 3 && <>
          <dl className="space-y-4 rounded-lg border border-line bg-surface-1 p-4 @[38rem]/setup:p-5">
            <div><dt className="text-xs font-medium text-fg-subtle">What your app saves</dt><dd className="mt-1 text-sm leading-relaxed text-fg">Bump will work this out from your app and original brief.</dd></div>
            {draft.description.trim() && <div><dt className="text-xs font-medium text-fg-subtle">Your extra instructions</dt><dd className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">{draft.description.trim()}</dd></div>}
            <div><dt className="text-xs font-medium text-fg-subtle">Access</dt><dd className="mt-1 text-sm text-fg">{access.label}</dd><dd className="mt-1 text-xs leading-relaxed text-fg-muted">{access.description}</dd></div>
            <div><dt className="text-xs font-medium text-fg-subtle">Example content</dt><dd className="mt-1 text-sm text-fg">{draft.copyExamples && draft.accessMode !== "private" ? "Copy sample content from public pages." : "Start new tables empty."}</dd></div>
          </dl>
          {ownBuildRunning ? <div role="status" className="flex items-start gap-3 rounded-md border border-line bg-surface-1 p-4"><Spinner className="mt-0.5 shrink-0" /><div><p className="text-sm font-medium text-fg">Updating your app…</p><p className="mt-1 text-xs leading-relaxed text-fg-muted">Bump is preparing the tables and connecting your app&apos;s data features. Follow the build in chat.</p></div></div>
            : draft.pending && !draft.pending.failed && <div role="status" className="rounded-md border border-line bg-surface-1 p-4"><p className="flex items-center gap-2 text-sm font-medium text-fg">{loading && <Spinner />}{loading ? "Checking the saved build…" : "Waiting for a verified updated build"}</p><p className="mt-1 text-xs leading-relaxed text-fg-muted">{ready ? "The saved app still has the previous database build. Refresh the status after your update finishes." : "The update is complete only when its saved app build and required tables have been verified."}</p></div>}
          {activeGenerationError && <SetupError>{activeGenerationError}</SetupError>}
          {draft.pending?.failed && !activeGenerationError && <SetupError>This backend update was stopped or failed. Review your choices and generate the backend again when you&apos;re ready.</SetupError>}
          {!isGenerating && installation?.reason && installation.status !== "ready" && installation.status !== "not_installed" && <SetupError>{installation.reason}</SetupError>}
          {!connection?.canManage && <p className="text-sm text-fg-muted">A project owner or workspace admin can generate the backend for this app.</p>}
          {generationDisabledReason && <p className="text-xs leading-relaxed text-fg-muted">{generationDisabledReason}</p>}
          <p className="text-xs leading-relaxed text-fg-subtle">Generating uses your selected model and workspace credits. You can test the saved build before publishing it.</p>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
            <Button variant="ghost" disabled={ownBuildRunning} onClick={() => goTo(2, true)}><ArrowLeft /> Change choices</Button>
            <div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={loading || isGenerating} onClick={onRefresh}><RefreshCw /> Check status</Button><Button disabled={!canGenerate} loading={ownBuildRunning} onClick={generate}><Sparkles />{ownBuildRunning ? "Generating backend…" : "Generate backend"}</Button></div>
          </div>
        </>}

        {step === 4 && ready && installation && <>
          <div className="flex items-start gap-3 rounded-lg border border-line bg-surface-1 p-4"><CheckCircle2 className="mt-0.5 size-5 shrink-0 text-brand-text" /><div><p className="text-sm font-semibold text-fg">Saved build verified</p><p className="mt-1 text-xs leading-relaxed text-fg-muted">The saved app build matches this database connection and its required tables. Test saving a record to check the app&apos;s data flow.</p></div></div>
          <div className="space-y-3"><h4 className="text-sm font-semibold text-fg">Required tables</h4><ul className="divide-y divide-line rounded-md border border-line">
            {installation.requiredTables.map((table) => <li key={table.name} className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-4 py-3"><span className="flex min-w-0 items-center gap-2 text-sm text-fg"><Database className="size-4 shrink-0 text-fg-subtle" /><span className="break-all">{table.name}</span></span><Tag>{table.accessMode === "private" ? "Private per user" : "Public read"}</Tag></li>)}
          </ul></div>
          <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed text-fg-muted"><li>Open your app and add or change a record. Sign in if the record is private.</li><li>Refresh the app and check that the record stays saved.</li><li>Open Manage data to confirm the same record appears in its table.</li></ol>
          <div className="flex flex-wrap gap-2"><Button variant="secondary" onClick={onPreview} disabled={loading}>Open preview <ExternalLink /></Button><Button variant="secondary" onClick={onManage}>Manage data</Button>{onPublish && <Button onClick={onPublish} disabled={!canPublish || loading || isGenerating}>Publish changes</Button>}</div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4"><Button variant="ghost" size="sm" onClick={() => goTo(2)}><ArrowLeft /> Update data setup</Button><Button variant="ghost" size="sm" onClick={onRefresh} disabled={loading}><RefreshCw /> Check status</Button></div>
        </>}
      </div>
    </div>
  );
}

function SetupError({ children }: { children: React.ReactNode }) {
  return <div role="alert" className="flex min-w-0 items-start gap-2 rounded-md border border-line bg-surface-1 p-3 text-sm text-danger-text"><AlertCircle className="mt-0.5 size-4 shrink-0" /><span className="min-w-0 flex-1 break-words">{children}</span></div>;
}
