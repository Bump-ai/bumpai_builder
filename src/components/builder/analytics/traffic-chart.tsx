"use client";

import * as React from "react";
import { LineChart } from "lucide-react";
import { Button } from "@/components/ui/button";
import { trafficChannels, type TrafficBucket, type TrafficChannel, type TrafficChannelSeries, type TrafficMetrics } from "@/lib/builder/analytics";

const metrics = [
  ["visits", "Visits"], ["views", "Page views"], ["viewsPerVisit", "Views per visit"],
  ["duration", "Visit duration"], ["engagement", "Engagement rate"],
] as const;
type Metric = keyof TrafficMetrics;
type ChartCursor = { index: number; x: number; y: number; width: number; height: number; keyboard?: boolean };
const exampleCurve = "M56 127 C140 130 186 118 248 107 S357 111 418 88 S527 75 585 63 S692 57 776 34";
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
function display(metric: Metric, value: number) {
  if (metric === "engagement") return number.format(value) + "%";
  if (metric === "duration") {
    const seconds = Math.round(value);
    return seconds < 60 ? seconds + "s" : Math.floor(seconds / 60) + "m " + seconds % 60 + "s";
  }
  return number.format(value);
}

export function TrafficChart({ series, channel, channelSeries, searchSeries, totals, previousTotals, published, restricted, canPublish, onPublish, onSelectDates, footer }: {
  series: TrafficBucket[];
  channel: TrafficChannel;
  channelSeries?: TrafficChannelSeries;
  searchSeries?: { engine: TrafficBucket[]; assistant: TrafficBucket[] };
  totals?: TrafficMetrics;
  previousTotals?: TrafficMetrics | null;
  published: boolean;
  restricted: boolean;
  canPublish: boolean;
  onPublish: () => void;
  onSelectDates: (from: string, to: string) => void;
  footer?: React.ReactNode;
}) {
  const [metric, setMetric] = React.useState<Metric>("visits");
  const [cursor, setCursor] = React.useState<ChartCursor>();
  const [dragStart, setDragStart] = React.useState<number>();
  const [hiddenSearchSeries, setHiddenSearchSeries] = React.useState<("engine" | "assistant")[]>([]);
  const example = !published && !restricted;
  const hourly = series.length > 1 && Date.parse(series[1].date) - Date.parse(series[0].date) === 3600000;
  const canDrag = series.length > 1 && !hourly;
  const previousValue = previousTotals?.[metric];
  const change = totals && previousValue ? (totals[metric] - previousValue) / previousValue : undefined;
  const label = metrics.find(([key]) => key === metric)![1];
  const gradient = React.useId();
  const peak = Math.max(...series.map(item => item[metric]), 1);
  const max = metric === "engagement" ? 100 : Math.ceil(peak / 4) * 4;
  const x = (index: number) => 56 + index * 720 / Math.max(1, series.length - 1);
  const y = (value: number) => 150 - value * 136 / max;
  const points = (buckets: TrafficBucket[]) => buckets.map((item, index) => `${x(index)},${y(item[metric])}`).join(" ");
  const split = searchSeries && series.length && (metric === "visits" || metric === "views") ? searchSeries : undefined;
  const searchLines = split ? ([
    ["engine", "Search engines", split.engine, "text-brand", undefined],
    ["assistant", "AI assistants", split.assistant, "text-emerald-500", "6 3"],
  ] as const) : [];
  const activeSearchLines = searchLines.filter(([key]) => !hiddenSearchSeries.includes(key));
  const dateFormat = new Intl.DateTimeFormat(undefined, hourly ? { hour: "numeric", timeZone: "UTC" }
    : { month: "short", day: "numeric", timeZone: "UTC" });
  const date = (value: string) => dateFormat.format(new Date(value));
  const tooltipDate = (value: string) => hourly ? new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", hour: "numeric", timeZone: "UTC",
  }).format(new Date(value)) : date(value);
  const pointer = (event: React.PointerEvent<SVGSVGElement>): ChartCursor => {
    const rect = event.currentTarget.getBoundingClientRect();
    const mouseX = event.clientX - rect.left;
    const index = Math.max(0, Math.min(series.length - 1, Math.round((800 * mouseX / rect.width - 56) * (series.length - 1) / 720)));
    return { index, x: mouseX, y: event.clientY - rect.top, width: rect.width, height: rect.height };
  };
  const active = cursor?.index;
  const selection = active === undefined ? undefined : series[active];
  const rows = selection && active !== undefined ? [
    [channel === "all" ? "Overall" : trafficChannels.find(([key]) => key === channel)![1], selection[metric]] as const,
    ...(channel === "all" ? trafficChannels.flatMap(([key, name]) => {
      const bucket = key === "all" ? undefined : channelSeries?.[key]?.[active];
      return bucket ? [[name, bucket[metric]] as const] : [];
    }) : activeSearchLines.map(([, name, buckets]) => [name, buckets[active]?.[metric] ?? 0] as const)),
  ] : [];
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <section aria-label="Traffic chart" className={`relative overflow-hidden rounded-xl border border-line bg-surface-2 p-4 sm:p-5${example ? " min-h-80" : ""}`}>
      <div className={published ? "" : "pointer-events-none opacity-30"} aria-hidden={!published || undefined}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm text-fg-muted">{example ? "Visits" : label}</h3>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <p className={example ? "text-sm text-fg-muted" : "text-2xl font-semibold tabular-nums text-fg"}>
                {example ? "Example chart" : totals ? display(metric, totals[metric]) : "—"}
              </p>
              {change !== undefined && <span className="text-xs font-medium tabular-nums text-fg-muted" title="Change from the previous period">
                {new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" }).format(change)} <span className="sr-only">vs. previous period</span>
              </span>}
            </div>
          </div>
          <div className="w-40 max-w-full">
            <select disabled={!published} aria-label="Metric" value={example ? "visits" : metric} onChange={event => setMetric(event.target.value as Metric)}
              className="h-8 w-full rounded-md border border-line bg-surface-1 pl-3 text-sm text-fg">
              {metrics.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
            </select>
          </div>
        </div>
        <div className="relative mt-3">
          <svg viewBox="0 0 800 180" className="block h-44 w-full overflow-visible select-none focus-visible:outline-brand" role="img"
            tabIndex={series.length ? 0 : undefined}
            aria-label={label + " over the selected period" + (series.length ? ". Use left and right arrows to explore." : "") + (canDrag ? " Drag to select dates." : "")}
            onPointerMove={event => { if (series.length && event.pointerType !== "touch") setCursor(pointer(event)); }}
            onPointerDown={event => {
              if (!canDrag || event.pointerType !== "mouse" || event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              const next = pointer(event);
              setCursor(next);
              setDragStart(next.index);
            }}
            onPointerUp={event => {
              if (dragStart === undefined) return;
              const next = pointer(event);
              setDragStart(undefined);
              if (!series[dragStart] || !series[next.index]) return;
              if (next.index === dragStart) {
                setCursor(next);
                return;
              }
              setCursor(undefined);
              onSelectDates(series[Math.min(dragStart, next.index)].date, series[Math.max(dragStart, next.index)].date);
            }}
            onKeyDown={event => {
              if (event.key === "Escape") {
                setCursor(undefined);
                return;
              }
              if (!series.length || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
              event.preventDefault();
              const index = active === undefined ? 0 : Math.max(0, Math.min(series.length - 1, active + (event.key === "ArrowLeft" ? -1 : 1)));
              const rect = event.currentTarget.getBoundingClientRect();
              setCursor({ index, x: x(index) * rect.width / 800, y: y(series[index][metric]) * rect.height / 180, width: rect.width, height: rect.height, keyboard: true });
            }}
            onLostPointerCapture={() => setDragStart(undefined)}
            preserveAspectRatio="none" onPointerLeave={() => setCursor(undefined)} onBlur={() => setCursor(undefined)}>
            <defs><linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="currentColor" stopOpacity=".18" /><stop offset="100%" stopColor="currentColor" stopOpacity="0" /></linearGradient></defs>
            {ticks.map(tick => <g key={tick}>
              <line x1="56" x2="776" y1={y(max * tick)} y2={y(max * tick)} className="stroke-line" strokeDasharray="4 4" />
              {published && <text x="44" y={y(max * tick) + 4} textAnchor="end" className="fill-fg-muted text-[12px]">{display(metric, max * tick)}</text>}
            </g>)}
            {example && <g className="text-brand">
              <path d={`${exampleCurve} V150 H56 Z`} fill={`url(#${gradient})`} />
              <path d={exampleCurve} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            </g>}
            {series.length > 0 && !split && <g className="text-brand">
              <polygon points={`${x(0)},150 ${points(series)} ${x(series.length - 1)},150`} fill={`url(#${gradient})`} />
              <polyline points={points(series)} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            </g>}
            {activeSearchLines.map(([key, , buckets, color, dash]) =>
              <polyline key={key} points={points(buckets)} fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray={dash} vectorEffect="non-scaling-stroke" className={color} />)}
            {series.map((item, index) => (index % Math.ceil(series.length / 5) === 0) &&
              <text key={item.date} x={x(index)} y="173" textAnchor="middle" className="fill-fg-muted text-[12px]">{date(item.date)}</text>)}
            {dragStart !== undefined && active !== undefined && <rect x={x(Math.min(dragStart, active))} y="14"
              width={Math.abs(x(dragStart) - x(active))} height="136" className="fill-brand/15" />}
            {selection && active !== undefined && <g className="text-brand">
              <line x1={x(active)} x2={x(active)} y1="14" y2="150" stroke="currentColor" strokeDasharray="3 3" />
              {!split && <circle cx={x(active)} cy={y(selection[metric])} r="4" fill="currentColor" />}
              {activeSearchLines.map(([key, , buckets, color]) =>
                <circle key={key} cx={x(active)} cy={y(buckets[active]?.[metric] ?? 0)} r="4" fill="currentColor" className={color} />)}
            </g>}
          </svg>
          {cursor && selection && dragStart === undefined && <div role="tooltip"
            className="pointer-events-none absolute z-10 w-40 max-w-full rounded-xl border border-line bg-surface-1 p-3 text-xs text-fg shadow-overlay"
            style={{
              left: cursor.x + 172 <= cursor.width ? Math.max(0, cursor.x + 12) : Math.max(0, cursor.x - 172),
              top: Math.max(0, Math.min(cursor.y - 12, cursor.height - (46 + 20 * rows.length))),
            }}>
            <p className="mb-1.5 text-sm font-semibold">{tooltipDate(selection.date)}</p>
            <dl>{rows.map(([name, value], index) => <div key={name} className={index === 0
              ? "flex h-5 items-center justify-between gap-2 font-semibold"
              : "flex h-5 items-center justify-between gap-2 pl-3.5 text-fg-muted"}>
              <dt className="flex items-center gap-1.5">{index === 0 && <span aria-hidden className="size-2 shrink-0 rounded-full bg-brand" />}{name}</dt>
              <dd className="shrink-0 tabular-nums">{display(metric, value)}</dd>
            </div>)}</dl>
          </div>}
          <span className="sr-only" aria-live="polite">{cursor?.keyboard && selection
            ? [tooltipDate(selection.date), ...rows.map(([name, value]) => name + " " + display(metric, value))].join(". ")
            : ""}</span>
        </div>
        <div className="flex min-h-4 justify-between gap-2 text-xs text-fg-muted">
          <span>{totals?.visits === 0 ? "No visits in this date range" : canDrag ? "Drag to narrow the date range" : ""}</span>
          <span>{published ? "UTC" : ""}</span>
        </div>
        {split && <div role="group" aria-label="Search traffic series" className="mb-2 flex flex-wrap gap-2 text-xs">
          {searchLines.map(([key, name, buckets, color]) => {
            const enabled = !hiddenSearchSeries.includes(key);
            return <button key={key} type="button" aria-pressed={enabled}
              className="rounded-full border border-line px-2 py-1 text-fg-muted hover:text-fg aria-pressed:bg-surface-3 aria-pressed:text-fg"
              onClick={() => setHiddenSearchSeries(hidden => enabled ? [...hidden, key] : hidden.filter(item => item !== key))}>
              <span aria-hidden className={`mr-1 ${color}`}>{key === "engine" ? "●" : "◌"}</span>
              {name} {display(metric, buckets.reduce((total, bucket) => total + bucket[metric], 0))}
            </button>;
          })}
        </div>}
        {footer}
      </div>
      {!published && <div className="absolute inset-0 grid place-items-center p-4">
        <div className="w-full max-w-[410px] rounded-xl border border-line bg-surface-2 px-5 py-7 text-center shadow-sm sm:px-8">
          <LineChart className="mx-auto mb-3 size-5 text-fg-muted" aria-hidden />
          <p className="text-sm font-semibold text-fg">{restricted ? "Make your app public to track visits" : "Publish your app to start tracking visits"}</p>
          <p className="mt-1 text-sm text-fg-muted">Share your app with a public URL to see its traffic here.</p>
          {canPublish && <Button type="button" className="mt-3" size="sm" onClick={onPublish}>{restricted ? "Manage publishing" : "Publish"}</Button>}
        </div>
      </div>}
    </section>
  );
}
