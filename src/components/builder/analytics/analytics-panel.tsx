"use client";

import * as React from "react";
import { Activity, ArrowUpRight, CircleHelp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/lib/api/client";
import { trafficChannels, type TrafficBreakdown, type TrafficChannel, type TrafficReport } from "@/lib/builder/analytics";
import type { PublishState } from "@/types";
import { MorePanel } from "../builder-more-panels";
import { TrafficChart } from "./traffic-chart";
import { GoogleSearches, SearchGrowth, SeoReviewCard, scrollToGoogleSearches, useSeoReview } from "./seo-panel";

const ranges = [
  ["today", "Today"], ["yesterday", "Yesterday"], ["24h", "Last 24 hours"], ["7", "Last 7 days"],
  ["14", "Last 14 days"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["custom", "Custom range"],
] as const;
const selectClass = "h-8 max-w-full rounded-md border border-line bg-surface-2 px-2 text-sm text-fg";
const countryNames = new Intl.DisplayNames(undefined, { type: "region", fallback: "code" });
const percentage = new Intl.NumberFormat(undefined, { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });

function Definition({ children }: { children: string }) {
  return <span tabIndex={0} aria-label={children} title={children} className="inline-flex cursor-help rounded-full text-fg-subtle focus-visible:outline-brand">
    <CircleHelp aria-hidden className="size-3.5" />
  </span>;
}

function BreakdownRows({ rows, countries = false, total, limit = 5 }: { rows: TrafficBreakdown[]; countries?: boolean; total?: number; limit?: number }) {
  if (!rows.length) return <p className="py-3 text-sm text-fg-muted">No visits in this date range</p>;
  const item = (row: TrafficBreakdown) => {
    const code = countries && /^[A-Z]{2}$/.test(row.label) ? row.label : null;
    const name = code ? countryNames.of(code) || code : row.label;
    return <li key={row.label} className="col-span-2 grid min-w-0 grid-cols-subgrid items-center gap-3 text-sm text-fg">
      <div className="flex min-w-0 items-center gap-1.5 rounded bg-surface-3 px-2 py-1 dark:bg-black/40">
        {code && <span className="shrink-0 text-xs text-fg-muted" aria-hidden>{code}</span>}
        <span className="truncate" title={name}>{name}</span>
      </div>
      <span className="text-right tabular-nums" title={total ? `${row.count.toLocaleString()} visits` : undefined}>
        {total ? percentage.format(row.count / total) : row.count.toLocaleString()}
      </span>
    </li>;
  };
  return <>
    <ol className="grid grid-cols-[minmax(0,1fr)_auto] gap-y-1.5">{rows.slice(0, limit).map(item)}</ol>
    {rows.length > limit && <details className="mt-2 text-xs text-fg-muted">
      <summary className="cursor-pointer">Show {rows.length - limit} more</summary>
      <ol start={limit + 1} className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-y-1.5">{rows.slice(limit).map(item)}</ol>
    </details>}
  </>;
}

function Breakdown({ title, rows, unit, description }: { title: string; rows: TrafficBreakdown[]; unit: string; description: string }) {
  return (
    <section className="min-w-0 rounded-xl border border-line bg-surface-2 p-4" aria-label={title}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5"><h3 className="text-sm font-semibold text-fg">{title}</h3><Definition>{description}</Definition></div>
        <span className="text-xs text-fg-subtle">{unit}</span>
      </div>
      <BreakdownRows rows={rows} />
    </section>
  );
}

export function AnalyticsPanel({ projectId, publish, mock, canPublish, onPublish, onAsk, onFix, built = false, buildRevision = 0, initialChannel = "all" }: {
  projectId: string;
  publish: PublishState;
  mock: boolean;
  canPublish: boolean;
  onPublish: () => void;
  onAsk?: (prompt: string) => void;
  onFix?: (prompt: string) => void;
  built?: boolean;
  buildRevision?: number;
  initialChannel?: TrafficChannel;
}) {
  const base = `/api/projects/${encodeURIComponent(projectId)}/analytics`;
  const { isPublished } = publish;
  const published = isPublished && publish.visibility === "public";
  const [channel, setChannel] = React.useState<TrafficChannel>(initialChannel);
  const [range, setRange] = React.useState("7");
  const [customFrom, setCustomFrom] = React.useState("");
  const [customTo, setCustomTo] = React.useState("");
  const [customRange, setCustomRange] = React.useState<{ from: string; to: string }>();
  const [request, retry] = React.useReducer(value => value + 1, 0);
  const [changing, setChanging] = React.useState(false);
  const [settingsError, setSettingsError] = React.useState(false);
  const [result, setResult] = React.useState<{ key: string; report?: TrafficReport; error?: string }>();
  const query = new URLSearchParams({ range, channel });
  if (range === "custom" && customRange) {
    query.set("from", customRange.from);
    query.set("to", customRange.to);
  }
  const path = base + "?" + query.toString();
  const requestKey = path + ":" + request + ":" + isPublished + ":" + published;
  const datesReady = range !== "custom" || Boolean(customRange);
  const current = result?.key === requestKey ? result : undefined;
  const search = channel === "search" && (!isPublished || published);
  const [seoRefresh, refreshSeo] = React.useReducer(value => value + 1, 0);
  const seoBase = base + "/seo";
  const seo = useSeoReview(seoBase, search && !mock, built, [buildRevision, seoRefresh, publish.lastPublishedAt, publish.customDomain?.name].join(":"), onFix);

  function selectDates(from: string, to: string) {
    const dates = { from: from.slice(0, 10), to: to.slice(0, 10) };
    setCustomFrom(dates.from);
    setCustomTo(dates.to);
    setCustomRange(dates);
    setRange("custom");
  }

  React.useEffect(() => {
    if (mock || !isPublished || !datesReady) return;
    const controller = new AbortController();
    const fetchReport = () => apiClient.get<TrafficReport>(path, { signal: controller.signal }).then(
      report => { if (!controller.signal.aborted) setResult({ key: requestKey, report }); },
      error => { if (!controller.signal.aborted) setResult({ key: requestKey, error: error instanceof Error ? error.message : "Traffic data is unavailable." }); },
    );
    void fetchReport();
    const interval = published ? setInterval(fetchReport, 60_000) : undefined;
    return () => { controller.abort(); clearInterval(interval); };
  }, [path, requestKey, isPublished, published, mock, datesReady]);

  async function toggleTracking() {
    if (!current?.report || changing) return;
    const enabled = !current.report.trackingEnabled;
    setChanging(true);
    setSettingsError(false);
    try {
      await apiClient.patch(base + "/settings", { enabled });
      retry();
    } catch { setSettingsError(true); }
    finally { setChanging(false); }
  }

  const report = published && current?.report?.published ? current.report : undefined;
  const settings = current?.report;
  const publicUrl = publish.customDomain?.status === "active" ? `https://${publish.customDomain.name}` : publish.publishedUrl;
  const summaryPrompt = report && `Review this project's traffic for the selected date range. Visits: ${report.totals.visits}. Page views: ${report.totals.views}. Main sources: ${JSON.stringify(report.sources.slice(0, 5))}. Suggest practical ways to reach more visitors. Keep this to advice, without editing project files.`;
  const today = new Date().toISOString().slice(0, 10);
  const earliest = new Date(Date.now() - 89 * 86_400_000).toISOString().slice(0, 10);

  return (
    <MorePanel title="Analytics" description={published && (
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {publicUrl && <a href={publicUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-fg hover:underline">
          {publicUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")}<ArrowUpRight className="size-3" aria-hidden />
        </a>}
        <span className="inline-flex items-center gap-1.5"><Activity className="size-3 text-brand" aria-hidden />{report ? `${report.active.toLocaleString()} current ${report.active === 1 ? "visit" : "visits"}` : "Current visits"}</span>
      </span>
    )} action={published && <select aria-label="Date range" className={selectClass} value={range} onChange={event => setRange(event.target.value)}>
      {ranges.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>}>
      {(!publish.isPublished || published) && <div role="group" aria-label="Traffic channel" className="flex w-fit max-w-full gap-0.5 overflow-x-auto rounded-full border border-line bg-surface-2 p-0.5">
        {trafficChannels.map(([key, label]) => <button key={key} type="button" aria-pressed={channel === key} onClick={() => setChannel(key)}
          className="flex shrink-0 items-center gap-1.5 rounded-full border border-transparent px-2.5 py-1 text-sm font-medium text-fg-muted hover:text-fg focus-visible:outline-brand aria-pressed:border-line-strong aria-pressed:bg-surface-3 aria-pressed:text-fg">
          {label}{report && <span className="text-xs tabular-nums text-fg-subtle">{report.channels[key].toLocaleString()}</span>}
        </button>)}
      </div>}
      {published && range === "custom" && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        selectDates(customFrom, customTo);
      }}>
        <label className="grid gap-1 text-xs text-fg-muted">From<input type="date" className={selectClass} value={customFrom} min={earliest} max={customTo || today} required onChange={event => setCustomFrom(event.target.value)} /></label>
        <label className="grid gap-1 text-xs text-fg-muted">To<input type="date" className={selectClass} value={customTo} min={customFrom || earliest} max={today} required onChange={event => setCustomTo(event.target.value)} /></label>
        <Button type="submit" size="sm" variant="secondary">Apply dates</Button>
      </form>}
      {published && datesReady && !mock && !current && <p role="status" className="text-sm text-fg-muted">Loading traffic…</p>}
      {current?.error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
        {current.error}<Button type="button" variant="secondary" size="sm" onClick={retry}>Retry</Button>
      </div>}
      {mock && <p className="text-sm text-fg-muted">Traffic reporting is available when the Builder is connected to a project.</p>}
      {published && settings?.trackingEnabled === false && <div className="rounded-lg border border-line bg-surface-2 px-4 py-2.5 text-sm text-fg-muted" role="status">
        Visitor analytics is paused. This report shows previously collected traffic.
      </div>}
      <TrafficChart series={report?.series ?? []} searchSeries={channel === "search" ? report?.searchSeries : undefined}
        channel={channel} channelSeries={report?.channelSeries}
        totals={report?.totals} previousTotals={report?.previousTotals} published={published} restricted={publish.isPublished}
        canPublish={canPublish} onPublish={onPublish} onSelectDates={selectDates}
        footer={search && published ? <SearchGrowth review={seo.review} onRun={seo.run} url={publicUrl}
          onAsk={onAsk ? () => onAsk(`Help me grow search and AI referral traffic for this app. Review its public pages, SEO findings, and the selected search traffic report. Suggest keywords and pages grounded in available data, and ask about goals if needed.\n\n${JSON.stringify({ visits: report?.totals.visits, sources: report?.sources, findings: seo.review?.findings.map(item => item.title) })}`) : undefined} /> :
          channel === "all" && summaryPrompt && onAsk && <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-1 p-3.5">
          <div><h4 className="text-sm font-semibold text-fg">Ready to grow your audience?</h4>
            <p className="mt-1 text-sm text-fg-muted">Ask Bump AI for ideas based on how people find and use your app.</p></div>
          <Button size="sm" onClick={() => onAsk(summaryPrompt)}>Get more visitors</Button>
        </div>} />
      {search && published && !mock && <GoogleSearches key={publicUrl} base={seoBase} query={datesReady ? query.toString() : ""} onFix={onFix} onChange={refreshSeo}
        setupNeeded={seo.review?.findings.some(item => item.id === "google" && item.impact === "medium")} />}
      {report && <div className="space-y-3 @container/traffic">
        <div className="grid min-w-0 gap-3 @[480px]/traffic:grid-cols-2">
          {channel !== "direct" && <Breakdown title={search ? "SEO & AEO" : "Sources"} rows={report.sources} unit="Visits"
            description={search ? "Visits from search engines and AI assistants." : "Visits grouped by where people came from."} />}
          <div className={channel === "direct" ? "grid min-w-0 @[480px]/traffic:col-span-2" : "grid min-w-0"}>
            <Breakdown title="Pages" rows={report.pages} unit={search ? "From search & AI" : "Page views"}
              description="Routes with the most page views in this date range." />
          </div>
        </div>
        {channel === "all" && <section className="rounded-xl border border-line bg-surface-2 p-4" aria-label="Visitor profile">
          <div className="mb-2 flex items-center gap-1.5"><h3 className="text-sm font-semibold text-fg">Visitor profile</h3><Definition>Visit counts by country, device type, and browser.</Definition></div>
          <div className="grid min-w-0 gap-4 @[480px]/traffic:grid-cols-2">
            <div className="min-w-0"><h4 className="mb-2 text-sm font-medium text-fg-muted">Countries</h4><BreakdownRows rows={report.countries} countries /></div>
            <div className="min-w-0 @[480px]/traffic:border-l @[480px]/traffic:border-line @[480px]/traffic:pl-4">
              <h4 className="mb-2 text-sm font-medium text-fg-muted">Devices</h4><BreakdownRows rows={report.devices} total={report.totals.visits} />
              {report.browsers.length > 0 && <details className="mt-3 text-sm text-fg-muted">
                <summary className="cursor-pointer font-medium">Browsers</summary>
                <div className="mt-2"><BreakdownRows rows={report.browsers} total={report.totals.visits} /></div>
              </details>}
            </div>
          </div>
        </section>}
      </div>}
      {search && !mock && <SeoReviewCard state={seo} onGoogle={scrollToGoogleSearches} />}
      {settings && !search && <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-4" aria-label="Visitor analytics settings">
        <div>
          <h3 className="text-sm font-semibold text-fg">Visitor analytics {settings.trackingEnabled ? "enabled" : "paused"}</h3>
          <p className="mt-1 text-xs text-fg-muted">Public sites record visits and page views without analytics cookies or browser storage.</p>
          {settingsError && <p role="alert" className="mt-2 text-sm text-danger">Couldn’t change visitor analytics. Try again.</p>}
        </div>
        {settings.canManageTracking && <Button type="button" variant="secondary" size="sm" loading={changing} onClick={() => void toggleTracking()}>
          {settings.trackingEnabled ? "Pause collection" : "Enable analytics"}
        </Button>}
      </section>}
    </MorePanel>
  );
}
