"use client";

import * as React from "react";
import { AlertTriangle, Check, ChevronRight, CircleHelp, CircleX, ExternalLink, Lightbulb } from "lucide-react";
import { openSearchConnector } from "../connectors/search-console-connection";
import { SEARCH_CONSOLE_SETUP_PROMPT } from "@/lib/builder/connectors";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/lib/api/client";
import type { GoogleSearchReport, SeoCheck, SeoFinding, SeoReview } from "@/lib/builder/seo";

const reviewId = "analytics-seo-review";
const actionable = (finding: SeoFinding) => ["high", "medium", "low"].includes(finding.impact);
const errorMessage = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;

export function useSeoReview(base: string, enabled: boolean, built: boolean, revision: string | number, onFix?: (prompt: string) => void) {
  const [review, setReview] = React.useState<SeoReview>();
  const [busy, setBusy] = React.useState<"scan" | "repair" | SeoCheck>();
  const [error, setError] = React.useState("");
  const request = React.useRef(0);
  const autoAttempt = React.useRef(false);

  const scan = React.useCallback(async (automatic: boolean) => {
    const sequence = ++request.current;
    setBusy("scan");
    setError("");
    try {
      const result = await apiClient.post<SeoReview>(base + "/scan", { automatic });
      if (sequence === request.current) setReview(result);
    } catch (problem) {
      if (sequence === request.current) setError(errorMessage(problem, "Couldn’t run the SEO scan."));
    } finally {
      setBusy(undefined);
    }
  }, [base]);

  React.useEffect(() => {
    if (!enabled || busy) return;
    const controller = new AbortController();
    const load = () => {
      const sequence = ++request.current;
      void apiClient.get<SeoReview>(base, { signal: controller.signal }).then(result => {
        if (controller.signal.aborted || sequence !== request.current) return;
        setReview(result);
        if (result.status === "new" && result.eligible && !autoAttempt.current) {
          autoAttempt.current = true;
          void scan(true);
        }
      }, problem => {
        if (!controller.signal.aborted && sequence === request.current) setError(errorMessage(problem, "Couldn’t load the SEO review."));
      });
    };
    load();
    const timer = review?.status === "scanning" || built && !review?.eligible ? setInterval(load, 2500) : undefined;
    return () => { controller.abort(); clearInterval(timer); };
  }, [base, enabled, built, revision, busy, review?.status, review?.eligible, scan]);

  async function ignore(id: SeoCheck, ignored: boolean) {
    const sequence = ++request.current;
    setBusy(id);
    setError("");
    try {
      const result = await apiClient.patch<SeoReview>(base + "/findings/" + id, { ignored });
      if (sequence === request.current) setReview(result);
    } catch (problem) { setError(errorMessage(problem, "Couldn’t update the finding.")); }
    finally { setBusy(undefined); }
  }

  async function fix(findings: SeoCheck[]) {
    if (!onFix) return;
    ++request.current;
    setBusy("repair");
    setError("");
    try {
      const result = await apiClient.post<{ prompt: string }>(base + "/repair", { findings });
      onFix(result.prompt);
    } catch (problem) { setError(errorMessage(problem, "Couldn’t prepare the SEO fixes.")); }
    finally { setBusy(undefined); }
  }

  function run() {
    document.getElementById(reviewId)?.scrollIntoView?.({ block: "start", behavior: "smooth" });
    if (!busy && review?.eligible && review.status !== "scanning") void scan(false);
  }

  return { review, busy, error, ignore, fix, run, canFix: Boolean(onFix) };
}

const icons = {
  high: [CircleX, "text-red-500", "High impact"],
  medium: [AlertTriangle, "text-orange-500", "Medium impact"],
  low: [Lightbulb, "text-blue-500", "Low impact"],
  pass: [Check, "text-emerald-500", "Passed"],
  skipped: [CircleHelp, "text-fg-subtle", "Not checked"],
} as const;

export function SeoReviewCard({ state, onGoogle }: { state: ReturnType<typeof useSeoReview>; onGoogle: () => void }) {
  const { review, busy, error, ignore, fix, run, canFix } = state;
  const scanning = busy === "scan" || review?.status === "scanning";
  const ignored = review?.findings.filter(item => review.ignored.includes(item.id) && actionable(item)) ?? [];
  const visible = review?.findings.filter(item => !ignored.includes(item)) ?? [];
  const pending = review?.pendingVerification ?? [];
  const issues = visible.filter(item => actionable(item) && !pending.includes(item.id));
  const fixes = issues.filter(item => item.id !== "google");
  const ordered = [...issues, ...visible.filter(item => pending.includes(item.id)), ...visible.filter(item => !actionable(item) && !pending.includes(item.id))];
  const badge = scanning || !review?.scannedAt ? undefined : pending.length > 0 && issues.length === 0 ? "Ready to rescan" : review.stale ? "Out of date" : "Up to date";
  const summary = scanning ? "Scanning your project…" : !review ? "Checking the latest review…" :
    !review.eligible ? "Build your app once to run the SEO & AI search review." :
      review.status === "failed" ? "The scan couldn’t finish. Scan again to retry." :
        review.status === "new" ? "Check how search engines and AI assistants can find your app." :
          issues.some(item => item.impact === "high") ? "Some issues can keep search engines from finding your app." :
            issues.length ? "A few things to tidy up, but nothing critical." :
              pending.length ? "Scan again to verify your fixes." : "No issues found in the checks that ran.";

  function row(item: SeoFinding, isIgnored = false) {
    const verification = pending.includes(item.id);
    const [Icon, color, label] = icons[verification ? "pass" : item.impact];
    return <details key={item.id} className="group border-t border-line">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 text-sm font-medium text-fg hover:bg-surface-3/50 [&::-webkit-details-marker]:hidden">
        <Icon className={`size-4 shrink-0 ${color}`} aria-label={label} role="img" />
        <span className={item.impact === "pass" || item.impact === "skipped" ? "text-fg-muted" : ""}>{item.title}</span>
        {verification && <span className="rounded border border-line px-1.5 text-xs text-fg-muted">Awaiting verification</span>}
        <ChevronRight aria-hidden className="ml-auto size-4 shrink-0 text-fg-muted group-open:rotate-90" />
      </summary>
      <div className="space-y-2 px-4 pb-4 pl-11 text-sm text-fg-muted">
        <p>{item.description}</p>
        {!!item.paths?.length && <ul className="space-y-1 break-all text-xs">{item.paths.map(path => <li key={path}><code>{path}</code></li>)}</ul>}
        {isIgnored ? <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => void ignore(item.id, false)}>Restore</Button> :
          actionable(item) && !verification && <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={Boolean(busy) || item.id !== "google" && !canFix}
              onClick={() => item.id === "google" ? onGoogle() : void fix([item.id])}>Try to fix</Button>
            <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => void ignore(item.id, true)}>Ignore</Button>
          </div>}
      </div>
    </details>;
  }

  return <section id={reviewId} aria-label="Your SEO & AI search review" className="scroll-mt-4 rounded-xl border border-line bg-surface-2">
    <header className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-fg">Your SEO &amp; AI search review</h3>
          {badge && <span className="rounded border border-line px-1.5 py-0.5 text-xs text-fg-muted">{badge}</span>}
        </div>
        <p role={scanning ? "status" : undefined} className="mt-1 text-sm text-fg-muted">{summary}</p>
        {review?.partial && !scanning && <p className="mt-1 text-xs text-fg-muted">Some checks couldn’t cover the entire build.</p>}
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={!review?.eligible || scanning || Boolean(busy)} onClick={run}>
          {review?.scannedAt ? "Scan again" : "Scan project"}
        </Button>
        {!!fixes.length && <Button size="sm" disabled={!canFix || Boolean(busy) || scanning} onClick={() => void fix(fixes.map(item => item.id))}>Try to fix all</Button>}
      </div>
    </header>
    {error && <p role="alert" className="px-4 pb-3 text-sm text-danger">{error}</p>}
    {ordered.map(item => row(item))}
    {ignored.length > 0 && <details className="border-t border-line">
      <summary className="cursor-pointer px-4 py-3 text-sm text-fg-muted">Ignored findings ({ignored.length})</summary>
      {ignored.map(item => row(item, true))}
    </details>}
  </section>;
}

export function SearchGrowth({ review, onRun, onAsk, url }: { review?: SeoReview; onRun: () => void; onAsk?: () => void; url?: string | null }) {
  const preview = review?.preview;
  return <div className="mt-4 rounded-lg border border-line bg-surface-1 p-3.5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h4 className="text-sm font-semibold text-fg">Ready to grow your search traffic?</h4>
        <p className="mt-1 text-sm text-fg-muted">Help people find your app on Google and through AI assistants.</p></div>
      <div className="flex flex-wrap gap-2">
        {onAsk && <Button size="sm" onClick={onAsk}>Get more search traffic</Button>}
        <Button size="sm" variant="secondary" onClick={onRun}>Run SEO scan</Button>
      </div>
    </div>
    {preview && <div className="mt-3 border-t border-line pt-3 text-sm">
      <p className="font-medium text-fg">{preview.title || "Search preview"}</p>
      {url && <a href={url} target="_blank" rel="noreferrer" className="break-all text-xs text-brand hover:underline">{url}</a>}
      {preview.description && <p className="mt-1 text-fg-muted">{preview.description}</p>}
    </div>}
  </div>;
}

export function GoogleSearches({ base, query, onFix, onChange, setupNeeded }: {
  base: string; query: string; onFix?: (prompt: string) => void; onChange: () => void; setupNeeded?: boolean;
}) {
  const [result, setResult] = React.useState<{ query: string; report: GoogleSearchReport }>();
  const [error, setError] = React.useState("");
  const [message, setMessage] = React.useState("");
  const [expanded, setExpanded] = React.useState(false);
  const [refresh, reload] = React.useReducer(value => value + 1, 0);
  const [sort, setSort] = React.useState<"clicks" | "impressions">("clicks");
  const endpoint = base + "/google";
  const report = result?.query === query ? result.report : undefined;
  React.useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("google");
    if (result === "error") setError("Google authorization couldn’t be completed. Try connecting again.");
    if (result === "connected" && !onFix) return;
    if (result === "connected") {
      setMessage("Google account connected.");
      const expected = sessionStorage.getItem("bump:search-console-return");
      sessionStorage.removeItem("bump:search-console-return");
      if (expected && expected === url.searchParams.get("googleResult")) onFix?.(SEARCH_CONSOLE_SETUP_PROMPT);
    }
    if (result) {
      url.searchParams.delete("google");
      url.searchParams.delete("googleResult");
      window.history.replaceState(window.history.state, "", url);
    }
  }, [onFix]);
  React.useEffect(() => { const changed = () => reload(); window.addEventListener("bump:search-connector-changed", changed); return () => window.removeEventListener("bump:search-connector-changed", changed); }, []);
  React.useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    void apiClient.get<GoogleSearchReport>(endpoint + "?" + query, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult({ query, report: data }); },
        problem => { if (!controller.signal.aborted) setError(errorMessage(problem, "Couldn’t load Google searches.")); });
    return () => controller.abort();
  }, [endpoint, query, refresh]);

  const rows = [...(report?.rows ?? [])].sort((left, right) => right[sort] - left[sort]);
  const publicReport = report?.status === "connected";
  return <section id="analytics-google-searches" aria-label="Google searches" className="scroll-mt-4 space-y-3 rounded-xl border border-line bg-surface-2 p-4">
    <div className="flex items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-fg"><GoogleMark />Google searches</h3>
      <div className="flex flex-wrap items-center gap-2">
        {report?.canManage && <Button size="sm" variant="ghost" onClick={() => openSearchConnector()}>Open settings</Button>}
        {publicReport && <a href="https://search.google.com/search-console" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg">Search Console <ExternalLink className="size-3" aria-hidden /></a>}
      </div>
    </div>
    {!publicReport && <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-fg-muted">{report?.status === "unverified" ? "Your Google connection needs a few more setup steps before this site’s searches are available." :
        report?.status === "unavailable" ? "Google Search Console isn’t configured for this environment." :
          report?.status === "reconnect" ? "Reconnect Google Search Console to restore access." :
            !query ? "Apply a date range to see Google searches." : "Connect Google Search Console to see how your site performs in Google Search."}</p>
      {report?.canManage && report.status === "disconnected" && <Button size="sm" onClick={() => openSearchConnector()}>Connect</Button>}
      {report?.canManage && ["unverified", "reconnect"].includes(report.status) && <Button size="sm" disabled={!onFix} onClick={() => onFix?.(SEARCH_CONSOLE_SETUP_PROMPT)}>Set up with Builder</Button>}
    </div>}
    {report?.status === "disconnected" && <div aria-hidden className="space-y-2 py-1 opacity-65 blur-[2px]">
      {["max-w-[85%]", "max-w-[55%]", "max-w-[34%]"].map(width => <div key={width} className="grid grid-cols-[1fr_2.5rem_2.5rem] items-center gap-6">
        <div className={`h-3 w-full rounded bg-surface-3 ${width}`} />
        <div className="ml-auto h-2 w-4 rounded bg-surface-3" /><div className="ml-auto h-2 w-5 rounded bg-surface-3" />
      </div>)}
    </div>}
    {publicReport && <>
      {report.totals && <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-fg-muted">
        <span>{report.totals.clicks.toLocaleString()} clicks</span><span>{report.totals.impressions.toLocaleString()} impressions</span>
        <span>{report.totals.impressions ? (report.totals.ctr * 100).toFixed(1) + "%" : "—"} CTR</span><span>{report.totals.impressions ? report.totals.position.toFixed(1) : "—"} avg. position</span>
      </div>}
      {rows.length ? <div className="overflow-x-auto"><table className="w-full min-w-[20rem] text-sm">
        <thead className="text-left text-xs text-fg-muted"><tr><th scope="col" className="py-1">Search query</th>
          <th scope="col" className="px-2 text-right" aria-sort={sort === "clicks" ? "descending" : "none"}><button type="button" onClick={() => setSort("clicks")}>Clicks</button></th>
          <th scope="col" className="text-right" aria-sort={sort === "impressions" ? "descending" : "none"}><button type="button" onClick={() => setSort("impressions")}>Impressions</button></th></tr></thead>
        <tbody>{(expanded ? rows : rows.slice(0, 5)).map(row => <tr key={row.label} className="border-t border-line">
          <td className="break-all py-1.5">{row.label}</td><td className="px-2 text-right tabular-nums">{row.clicks.toLocaleString()}</td>
          <td className="text-right tabular-nums">{row.impressions.toLocaleString()}</td></tr>)}</tbody>
      </table></div> : <p className="text-sm text-fg-muted">{report.totals
        ? "Google returned totals but no individual search queries for this date range."
        : "Google has no search performance data for this date range."}</p>}
      {rows.length > 5 && <Button variant="ghost" size="sm" onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : "Show more searches"}</Button>}
      <p className="text-xs text-fg-muted">Google reports daily data in Pacific Time. Recent results can take a few days to appear.</p>
    </>}
    {publicReport && setupNeeded && onFix && <Button size="sm" variant="secondary" onClick={() => onFix(SEARCH_CONSOLE_SETUP_PROMPT)}>Complete setup</Button>}
    {message && <p role="status" className="text-xs text-fg-muted">{message}</p>}
    {error && <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-sm text-danger">{error}</p>
      <Button size="sm" variant="secondary" onClick={() => { setError(""); reload(); }}>Retry</Button>
    </div>}
  </section>;
}

function GoogleMark() {
  return <svg className="size-4 shrink-0" viewBox="0 0 24 24" aria-label="Google" role="img">
    <path fill="#4285F4" d="M21.6 12.2c0-.7-.1-1.4-.2-2.1H12v4h5.4a4.6 4.6 0 0 1-2 3v2.6h3.3c1.9-1.8 2.9-4.3 2.9-7.5z"/>
    <path fill="#34A853" d="M12 22c2.7 0 5-1 6.7-2.5l-3.3-2.6a6 6 0 0 1-3.4 1c-2.6 0-4.9-1.8-5.7-4.2H2.9v2.7A10 10 0 0 0 12 22z"/>
    <path fill="#FBBC05" d="M6.3 13.7a6 6 0 0 1 0-3.4V7.6H2.9a10 10 0 0 0 0 8.8l3.4-2.7z"/>
    <path fill="#EA4335" d="M12 6c1.5 0 2.8.5 3.8 1.5l2.9-2.8A9.6 9.6 0 0 0 12 2a10 10 0 0 0-9.1 5.6l3.4 2.7C7.1 7.8 9.4 6 12 6z"/>
  </svg>;
}

export function scrollToGoogleSearches() {
  document.getElementById("analytics-google-searches")?.scrollIntoView?.({ block: "start", behavior: "smooth" });
}
