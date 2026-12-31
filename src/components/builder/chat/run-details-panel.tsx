"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ChevronRight, ChevronDown, ChevronsUpDown, Clock3, Coins, Database, FileCode2, FileDiff as FileDiffIcon, ImageIcon, ListTree, MessageSquareText, Terminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Tooltip } from "@/components/ui/tooltip";
import { Markdown } from "@/components/common/markdown";
import { cachedBuilderRun, getBuilderRun, getBuilderRunImage, getBuilderRunSummary, type BuilderRunDetails } from "@/lib/api/builder";
import { RunFileDiff } from "./run-file-diff";
import type { ChatMessage, GeneratedAsset } from "@/types";
import { buildStaticPreviewUrl } from "@/lib/builder/wire-normalizer";
import { getBuilderAccessToken } from "@/lib/api/authenticated-fetch";
import { AuthenticatedImage } from "@/components/ui/authenticated-image";
import { cleanTimeline, timelineFile, type RunTimelineEntry } from "@/lib/builder/run-timeline";
import { ConnectorCallDetails } from "./connector-call-details";
import { CreditCard, Globe, KeyRound, Network, ShoppingCart } from "lucide-react";
import { SiResend } from 'react-icons/si';
import { ShopifyActionCard, ShopifyCardIntro, ShopifyProductCount } from '../connectors/shopify-connection';
import { StripeActionDetails, StripeProductHelp } from "./stripe-action-details";
import { formatCreditValue, creditValueHelp, creditValueLabel } from "@/lib/builder/run-credit-value";

const READ_IMAGE = /^Read (.+\.(?:png|jpe?g|webp))$/i;
const imagePreviewClass = "block h-auto max-h-64 w-auto max-w-[min(100%,28rem)]";
type TimelineEntry = RunTimelineEntry & { image?: GeneratedAsset };

export function RunDetailsPanel({ projectId, requestId, initialFile, openPreview, running, savedRun, savedRevision, previewVersion, messages, headerTarget, onBack }: {
  projectId: string;
  requestId: string;
  initialFile?: string;
  openPreview?: boolean;
  running: boolean;
  savedRun: boolean;
  savedRevision?: string;
  previewVersion?: number;
  messages: ChatMessage[];
  headerTarget: HTMLDivElement | null;
  onBack: () => void;
}) {
  const [details, setDetails] = React.useState<BuilderRunDetails | undefined>(() => running ? undefined : cachedBuilderRun(projectId, requestId));
  const [error, setError] = React.useState("");
  const [mode, setMode] = React.useState<"timeline" | "changes" | "preview">(openPreview ? "preview" : initialFile || requestId.startsWith("github-sync-") ? "changes" : "timeline");
  const [previewUrl, setPreviewUrl] = React.useState("");
  const [expanded, setExpanded] = React.useState<Set<string>>(new Set(initialFile ? [initialFile] : []));
  const [limit, setLimit] = React.useState(24);
  const showRunDetails = mode !== "preview";
  React.useEffect(() => {
    if (running) return;
    const controller = new AbortController();
    void getBuilderRun(projectId, requestId, controller.signal, showRunDetails).then(result => {
      if (controller.signal.aborted) return;
      setDetails(result);
      setError("");
    }, cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Unable to load run details.");
    });
    return () => controller.abort();
  }, [projectId, requestId, running, savedRun, savedRevision, showRunDetails, previewVersion]);
  const waitingForPreview = mode === "preview" && details?.outcome === "completed" &&
    Boolean(details.afterCheckpointId) && (!details.previewId || details.previewOutdated);
  React.useEffect(() => {
    if (!waitingForPreview) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    const poll = async () => {
      const result = await getBuilderRunSummary(projectId, requestId).catch(() => undefined);
      if (cancelled) return;
      if (result?.previewId) setDetails(current => current && current.afterCheckpointId === result.afterCheckpointId
        ? { ...current, previewId: result.previewId, previewOutdated: result.previewOutdated } : current);
      if ((!result?.previewId || result.previewOutdated) && ++attempts < 8) timer = setTimeout(poll, 5000);
    };
    timer = setTimeout(poll, 5000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [waitingForPreview, projectId, requestId, savedRevision]);
  React.useEffect(() => {
    if (mode !== "preview" || !details?.previewId || !/^[a-f0-9]{32}$/.test(details.previewId)) return;
    let cancelled = false;
    void getBuilderAccessToken().then(token => {
      if (!cancelled) setPreviewUrl(buildStaticPreviewUrl({
        projectId,
        token,
        previewId: details.previewId,
        previewDomain: process.env.NEXT_PUBLIC_PREVIEW_DOMAIN || "devsites.example.com",
        version: 0,
      }));
    }, () => {
      if (!cancelled) setError("Unable to authorize the saved preview.");
    });
    return () => { cancelled = true; };
  }, [details?.previewId, mode, projectId]);

  const runMessages = messages.filter(message => message.requestId === requestId);
  const activities = details?.timeline || runMessages.flatMap(message => {
    const activity = message.activity;
    if (!activity || (activity.tool === "run_progress" && !activity.timelineDetail)) return [];
    return [{ id: message.id, label: activity.timelineLabel || activity.label, timestamp: message.timestamp, detail: activity.timelineDetail, status: activity.status }];
  });
  const images = new Map(runMessages.flatMap(message => message.generatedAssets ?? [])
    .filter(asset => asset.status === "ready" && asset.url).map(asset => [asset.id, asset]));
  const timeline: TimelineEntry[] = [
    ...cleanTimeline([...activities].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))),
    ...Array.from(images.values(), image => ({ label: "Generated image", timestamp: image.createdAt, image })),
  ].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  const duration = details ? Math.floor(details.durationMs / 1000) : null;
  const liveFiles = new Map(runMessages.flatMap(message => message.edits ?? []).map(edit => [edit.path, edit]));
  const changes = details?.changes.slice(0, limit) || (running ? [...liveFiles.values()].slice(0, limit) : []);
  const changedPaths = new Set(details?.changes.map(change => change.path));
  const migrationFiles = [...changedPaths].filter(path => /^drizzle\/(?:migrations\/)?[^/]+\.sql$/.test(path));
  const shownDiffs = new Set<string>();
  const rows = timeline.map((entry, index) => {
    const file = timelineFile(entry.label);
    const imagePath = file?.verb === "Read" ? READ_IMAGE.exec(`Read ${file.path}`)?.[1] : undefined;
    const isDiff = file && !/^(?:Read|Reading)$/.test(file.verb) && changedPaths.has(file.path) && !shownDiffs.has(file.path);
    if (isDiff) shownDiffs.add(file.path);
    const isCommand = entry.label === "Ran command";
    const isDatabase = /database|supabase/i.test(entry.label);
    const hasMigration = entry.label === "Modified database" && migrationFiles.length > 0;
    const productCard = entry.detail?.kind === "resend-connected" || entry.detail?.kind === "stripe" && entry.detail.presentation === "product" || entry.detail?.kind === "shopify" && entry.detail.presentation === "connected";
    const compactShopify = entry.detail?.kind === 'shopify' && !entry.detail.fields.length && entry.detail.state !== 'failed';
    const canExpand = !productCard && !compactShopify && Boolean(entry.image || entry.detail || imagePath || isDiff || isCommand || hasMigration);
    const key = entry.image ? `image-${entry.image.id}` : entry.id || `activity-${index}`;
    return { entry, file, imagePath, isDiff, isCommand, isDatabase, hasMigration, canExpand, key };
  });
  const expandablePaths = mode === "timeline" ? rows.filter(row => row.canExpand).map(row => row.key) : changes.map(change => change.path);
  const allExpanded = expandablePaths.length > 0 && expandablePaths.every(path => expanded.has(path));
  const toggleFile = (path: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    return next;
  });

  const controls = <div className="flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2 py-1.5 lg:grid lg:grid-cols-[minmax(max-content,1fr)_auto_minmax(max-content,1fr)] lg:px-4" aria-label="Run controls">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 whitespace-nowrap">
      <Button size="sm" variant="secondary" onClick={onBack}><ArrowLeft />Back to latest</Button>
      {duration !== null && <span className="flex items-center gap-1 text-xs tabular-nums text-fg-muted" aria-label="Elapsed time">
        <Clock3 aria-hidden="true" className="size-3" />
        {Math.floor(duration / 60) ? `${Math.floor(duration / 60)}m ` : ""}{duration % 60}s
      </span>}
      {typeof details?.creditsUsed === "number" && <span className="flex items-center gap-1 text-xs tabular-nums text-fg-muted" title="Credits used">
        <Coins aria-hidden="true" className="size-3" />{details.creditsUsed.toFixed(2)}
      </span>}
      {typeof details?.platformCreditValueUsd === "number" && <span className="border-l border-line pl-2 text-xs tabular-nums text-fg" title={creditValueHelp}>
        <span className="sr-only">{creditValueLabel} </span>{formatCreditValue(details.platformCreditValueUsd)}
      </span>}
    </div>
    <span className="hidden text-sm font-semibold text-fg lg:block">{mode === "preview" ? "Saved preview" : "Details"}</span>
    <div className="ml-auto flex items-center gap-1">
      {mode !== "preview" && expandablePaths.length > 0 && (details || mode === "timeline") && (
        <Tooltip label={allExpanded ? "Collapse all" : "Expand all"}>
          <Button size="icon-sm" variant="secondary" aria-label={allExpanded ? "Collapse all" : "Expand all"}
            onClick={() => setExpanded(allExpanded ? new Set() : new Set(expandablePaths))}>
            <ChevronsUpDown />
          </Button>
        </Tooltip>
      )}
      <SegmentedControl size="sm" value={mode} options={[
        { value: "timeline", label: "Timeline", icon: <ListTree />, onClick: () => setMode("timeline") },
        { value: "changes", label: "Changes", icon: <FileDiffIcon />, disabled: Boolean(details && !changes.length && timeline.some(entry => entry.detail?.kind === "shopify")), onClick: () => setMode("changes") },
      ]} />
    </div>
  </div>;

  return <section className="flex size-full flex-col bg-surface-1" aria-label="Run details">
    {headerTarget && createPortal(controls, headerTarget)}
    <div className="shrink-0 border-b border-line lg:hidden">{controls}</div>
    <div className="min-h-0 flex-1 overflow-auto p-4">
      {!details && !error && <p role="status" className="text-sm text-fg-muted">{running ? "This run is still in progress." : "Loading saved run…"}</p>}
      {error && <p role="status" className="mb-3 text-sm text-fg-muted">{error}</p>}
      {mode === "preview" ? (
        previewUrl ? <div className="flex size-full flex-col gap-2">
          {details?.previewOutdated && <p role="status" className="text-sm text-fg-muted">Showing the last successful preview. The latest Code edits are saved and may not appear here yet.</p>}
          <iframe title="Saved run preview" className="min-h-0 w-full flex-1 border-0" src={previewUrl}
            referrerPolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox" />
        </div> :
          details && <p className="text-sm text-fg-muted">{details.previewId ? "Authorizing the saved preview…" : "A static preview is not available for this run yet."}</p>
      ) : mode === "timeline" ? <>
        <ol className="relative mx-auto w-full max-w-3xl space-y-0.5 before:absolute before:bottom-4 before:left-[13px] before:top-4 before:w-px before:bg-line/80">
          {rows.map(({ entry, file, imagePath, isDiff, isCommand, isDatabase, hasMigration, canExpand, key }) => {
            const open = canExpand && expanded.has(key);
            if (entry.detail?.kind === "stripe" && entry.detail.presentation === "product") return <li key={key} className="relative flex items-start gap-2.5 py-1">
              <span className="relative mt-1 grid size-7 shrink-0 place-items-center rounded-lg border border-line bg-surface-1 text-fg-muted"><CreditCard className="size-3.5" aria-hidden="true" /></span>
              <section aria-label={entry.label} className="min-w-0 flex-1 overflow-hidden rounded-2xl border border-line bg-surface-2">
                <h3 className="flex items-center gap-2 border-b border-line px-4 py-3 text-sm font-semibold">{entry.label}<StripeProductHelp /></h3>
                <div className="p-4"><StripeActionDetails fields={entry.detail.fields.filter(field => ["Name", "Description", "Price"].includes(field.label))} /></div>
              </section>
            </li>;
            if (entry.detail?.kind === "resend-connected") return <li key={key} className="relative ml-[38px] flex items-center gap-3 rounded-2xl border border-line bg-surface-2 p-4">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-black text-white"><SiResend aria-hidden /></span>
              <strong className="flex-1 break-words text-sm">{entry.detail.text}</strong>
              <a href="https://resend.com/docs" target="_blank" rel="noreferrer" className="text-xs text-fg-muted hover:underline">Docs ↗</a>
            </li>;
            if (entry.detail?.kind === "shopify" && entry.detail.presentation === "connected") return <li key={key} className="relative ml-[38px] rounded-2xl border border-line bg-surface-2"><ShopifyCardIntro title={entry.label} mode="connected" /></li>;
            if (entry.detail?.kind === 'shopify' && canExpand) return <li key={key} className="relative py-1">
              <div className="flex min-h-9 items-center gap-2.5 text-[13px]">
                <span className="relative grid size-7 shrink-0 place-items-center bg-surface-1 text-fg-muted"><ShoppingCart className="size-3.5" aria-hidden="true" /></span>
                <span>{entry.label}<ShopifyProductCount count={entry.detail.count} /></span>
              </div>
              <div className="ml-[38px] mt-1"><ShopifyActionCard title={entry.label} fields={entry.detail.fields} text={entry.detail.text}
                failed={entry.detail.state === 'failed' || entry.status === 'failed'} open={open} onOpenChange={() => toggleFile(key)} /></div>
            </li>;
            const Icon = entry.detail?.kind === 'shopify' ? /token/i.test(entry.label) ? KeyRound : /domain/i.test(entry.label) ? Globe : ShoppingCart : entry.detail?.kind === "stripe" ? CreditCard : entry.detail?.kind === "connector" || /connections|connectors/.test(entry.label) ? Network : entry.image || imagePath || entry.detail?.kind === "preview-inspection" ? ImageIcon : isCommand ? Terminal : isDatabase ? Database : file ? FileCode2 : entry.detail?.kind === "note" ? MessageSquareText : ListTree;
            const label = entry.image ? `${entry.label} · ${entry.image.title}` : entry.label;
            const content = <>
              <span className={`relative grid size-7 shrink-0 place-items-center rounded-lg border bg-surface-1 ${entry.status === "failed" ? "border-danger-text/30 text-danger-text" : "border-line text-fg-muted"}`}>
                <Icon className="size-3.5" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1 break-words">
                {file ? <>{file.verb} <code className="rounded bg-surface-3 px-1.5 py-0.5 text-xs text-fg">{file.path}</code></> :
                  entry.image ? <>{entry.label} <span className="ml-1 text-fg-muted">{entry.image.title}</span></> : entry.detail?.kind === "connector" ? <>{label} <code className="ml-1 rounded bg-surface-3 px-1.5 py-0.5 text-xs break-all">{entry.detail.method} {entry.detail.path}</code></> : label}
                {entry.detail?.kind === "shopify" && <ShopifyProductCount count={entry.detail.count} />}
                {entry.status === "failed" && <span className="ml-2 text-xs text-danger-text">Failed</span>}
                {entry.detail?.kind === "connector" && entry.detail.state === "pending" && <span className="ml-2 text-xs text-fg-muted">Needs approval</span>}
                {entry.detail?.kind === "stripe" && entry.detail.state === "pending" && <span className="ml-2 text-xs text-fg-muted">{entry.detail.text}</span>}
                {entry.detail?.kind === "connector" && entry.detail.state === "reconnect" && <span className="ml-2 text-xs text-fg-muted">Needs reconnect</span>}
              </span>
              {canExpand && <ChevronRight className={`size-3.5 shrink-0 text-fg-subtle transition-transform ${open ? "rotate-90" : ""}`} aria-hidden="true" />}
            </>;
            const rowClass = "relative flex min-h-9 w-full items-center gap-2.5 rounded-lg py-1 pr-2 text-left text-[13px] leading-5 text-fg";
            return <li key={key}>
              {canExpand ? <button type="button"
                className={`${rowClass} hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand`}
                aria-label={label} aria-expanded={open} onClick={() => toggleFile(key)}>{content}</button>
                : <div className={rowClass}>{content}</div>}
              {open && <div className={`relative mt-1.5 mb-2 ml-[38px] overflow-hidden rounded-lg border border-line bg-surface-2 ${entry.image || imagePath ? "w-fit max-w-[calc(100%-38px)]" : ""}`}>
                {entry.image?.url ? <AuthenticatedImage src={entry.image.url} alt={entry.image.altText || entry.image.title} className={imagePreviewClass} />
                : entry.detail?.kind === "connector" ? <ConnectorCallDetails detail={entry.detail} />
                : entry.detail?.kind === "shopify" ? null
                : entry.detail?.kind === "stripe" ? <div className="space-y-3 p-3"><StripeActionDetails fields={entry.detail.fields} />
                  {entry.detail.text && <p className="whitespace-pre-line text-sm text-fg-muted">{entry.detail.text}</p>}</div>
                : entry.detail?.kind === "preview-inspection" ? <div className="space-y-2 p-3">
                  <p className="break-all text-xs text-fg-muted">{entry.detail.text}</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {(entry.detail.hasSource ? ["source", "preview"] : ["preview"]).map(view => {
                      const label = view === "source" ? "Source" : "Rebuilt";
                      const id = entry.detail?.kind === "preview-inspection" ? entry.detail.inspectionId : "";
                      return <figure key={view} className="min-w-0 space-y-1">
                        <figcaption className="text-xs font-medium">{label}</figcaption>
                        <AuthenticatedImage src={`/api/projects/${projectId}/preview-inspections/${id}/${view}`} alt={`${label} page screenshot`} className="h-auto w-full rounded-md border border-line" />
                      </figure>;
                    })}
                  </div>
                </div>
                : entry.detail?.kind === "note" ? <div className="p-3 text-sm"><Markdown content={entry.detail.text} /></div>
                : entry.detail ? <div>
                  <p className="border-b border-line px-3 py-1.5 text-[11px] font-medium text-fg-muted">{entry.detail.kind === "sql" ? "SQL · values hidden" : "Shell"}</p>
                  <pre className="max-h-60 overflow-auto p-3 text-xs leading-5 text-fg"><code>{entry.detail.text}</code></pre>
                </div> : imagePath ? <SavedImage projectId={projectId} requestId={requestId} path={imagePath} />
                : isDiff && file ? <RunFileDiff key={details?.afterCheckpointId} projectId={projectId} requestId={requestId} path={file.path} />
                : hasMigration ? migrationFiles.map(path => <div key={path}>
                  <p className="border-b border-line px-3 py-1.5 text-xs text-fg-muted">Saved migration · <code>{path}</code></p>
                  <RunFileDiff projectId={projectId} requestId={requestId} path={path} />
                </div>) : <p className="p-3 text-xs text-fg-muted">This run did not record the command text.</p>}
              </div>}
            </li>;
          })}
        </ol>
        {details && !rows.length && <p className="text-sm text-fg-muted">No activity was recorded for this run.</p>}
      </> : <>
        {details && !changes.length && <p className="text-sm text-fg-muted">{details.sourceUnavailable ? "The checkpoints for this run are unavailable." : "No saved text changes."}</p>}
        {details?.truncated && <p className="mb-3 text-xs text-fg-muted">Some files exceeded the history inspection limits.</p>}
        <ul className="space-y-2">
          {changes.map(change => <li key={change.path} className="overflow-hidden rounded-md border border-line">
            <button type="button" disabled={running} aria-expanded={!running && expanded.has(change.path)}
              className="flex w-full items-center gap-2 bg-surface-2 px-3 py-2 text-left text-sm text-fg"
              onClick={() => toggleFile(change.path)}>
              <span className="text-xs capitalize text-fg-muted">{change.action}</span>
              <code className="truncate">{change.path}</code>
              {!running && <ChevronDown aria-hidden="true" className={`ml-auto size-4 shrink-0 text-fg-muted transition-transform ${expanded.has(change.path) ? "rotate-180" : ""}`} />}
            </button>
            {!running && expanded.has(change.path) && <RunFileDiff key={details?.afterCheckpointId} projectId={projectId} requestId={requestId} path={change.path} />}
          </li>)}
        </ul>
        {details && details.changes.length > limit && <Button className="mt-3" size="sm" variant="secondary" onClick={() => setLimit(value => value + 24)}>Show more files</Button>}
      </>}
    </div>
  </section>;
}

function SavedImage({ projectId, requestId, path }: { projectId: string; requestId: string; path: string }) {
  const [src, setSrc] = React.useState<string>();
  React.useEffect(() => {
    const controller = new AbortController();
    void getBuilderRunImage(projectId, requestId, path, controller.signal).then(result => {
      if (!controller.signal.aborted) setSrc(result.src);
    }, () => { if (!controller.signal.aborted) setSrc(""); });
    return () => controller.abort();
  }, [projectId, requestId, path]);
  if (!src) return <p role="status" className="p-3 text-xs text-fg-muted">{src === "" ? "This image is unavailable in the saved checkpoints." : "Loading saved image…"}</p>;
  return <figure>
    {/* The authenticated endpoint returns a size-bounded raster data URL. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={src} alt={path} className={imagePreviewClass} />
    <figcaption className="px-2 py-1 text-xs text-fg-muted">Saved checkpoint image</figcaption>
  </figure>;
}
