"use client";

import * as React from "react";
import { CircleHelp, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { apiClient } from "@/lib/api/client";
import { usageCategories, usageFunding, usageRanges, type ProjectUsage, type UsageCategory, type UsageRange } from "@/lib/builder/project-usage";
import { cn } from "@/lib/utils";
import { MorePanel } from "../builder-more-panels";
import { creditAmount, UsageChart, UsageDot } from "./usage-chart";

const categories = {
  platform: { label: "Platform builds", color: "bg-brand", description: "Model usage and active build compute when you build with Bump’s platform key." },
  byok: { label: "BYOK runtime", color: "bg-teal-500", description: "Active agent time when you build with your own key. The credit total comes from settled runtime charges." },
  images: { label: "Generated images", color: "bg-amber-500", description: "Images generated and saved by Bump’s built-in tools. These can use credits with either key mode." },
};

const funding = {
  purchased: { label: "Purchased credits", color: "bg-brand" },
  free: { label: "Free allowance", color: "bg-teal-500" },
  other: { label: "Other grants", color: "bg-amber-500" },
  unknown: { label: "Funding unavailable", color: "bg-fg-subtle" },
};

const controlClass = "h-9 max-w-full rounded-md border border-line bg-surface-1 px-2.5 text-sm text-fg focus-visible:outline-2 focus-visible:outline-brand";
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

function runtimeLabel(minutes: number) {
  const seconds = Math.round(minutes * 60);
  if (minutes > 0 && !seconds) return "<1 sec";
  if (seconds < 60) return `${seconds} sec`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${seconds % 60} sec`;
  return `${Math.floor(seconds / 3600)} hr ${Math.floor(seconds % 3600 / 60)} min`;
}

export function ProjectUsagePanel({ projectId, building }: { projectId: string; building: boolean }) {
  const [range, setRange] = React.useState<UsageRange>(30);
  const [category, setCategory] = React.useState<UsageCategory | "all">("all");
  const [group, setGroup] = React.useState<"category" | "funding">("category");
  const [refresh, retry] = React.useReducer(value => value + 1, 0);
  const [result, setResult] = React.useState<{ key: string; report?: ProjectUsage; error?: string }>();
  const path = `/api/projects/${encodeURIComponent(projectId)}/usage?days=${range}`;
  const key = `${path}:${refresh}:${building}`;
  const current = result?.key === key ? result : undefined;
  const report = current?.report;

  React.useEffect(() => {
    const controller = new AbortController();
    void apiClient.get<ProjectUsage>(path, { signal: controller.signal }).then(
      report => { if (!controller.signal.aborted) setResult({ key, report }); },
      error => {
        if (!controller.signal.aborted) setResult({
          key,
          error: error?.status === 403 ? "Your project role doesn’t include access to credit usage." : "Couldn’t load project usage.",
        });
      },
    );
    return () => controller.abort();
  }, [key, path]);

  const activeCategories = category === "all" ? usageCategories : [category];
  const series = group === "category"
    ? activeCategories.map(key => ({ key, ...categories[key] }))
    : usageFunding.map(key => ({ key, ...funding[key] }));
  const days = report?.days.map(day => {
    const values = group === "category"
      ? activeCategories.map(category => sum(Object.values(day.credits[category])))
      : usageFunding.map(source => sum(activeCategories.map(category => day.credits[category][source])));
    return { date: day.date, values, total: sum(values) };
  }) ?? [];
  const total = sum(days.map(day => day.total));
  const free = sum(report?.days.map(day => sum(activeCategories.map(category => day.credits[category].free))) ?? []);

  return <MorePanel title="Usage" description="Credits spent on this project." action={
    <Button variant="secondary" size="sm" onClick={retry} disabled={!current} aria-label="Refresh usage">
      <RotateCw className="size-3.5" aria-hidden /> Refresh
    </Button>
  }>
    <section aria-label="Credit history" className="space-y-4 rounded-xl border border-line bg-surface-2 p-4 sm:p-5">
      {report && <div className="flex flex-wrap items-center justify-between gap-2">
        <div><p className="text-2xl font-semibold tabular-nums text-fg">{creditAmount.format(total)} credits</p>
          <p className="mt-1 text-xs text-fg-muted">{creditAmount.format(free)} from free allowance</p></div>
        <p className="text-xs text-fg-subtle">Daily totals · UTC</p>
      </div>}
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Credit category" value={category} className={controlClass} onChange={event => setCategory(event.target.value as typeof category)}>
          <option value="all">All credits</option>
          {usageCategories.map(key => <option key={key} value={key}>{categories[key].label}</option>)}
        </select>
        <select aria-label="Usage date range" value={range} className={controlClass} onChange={event => setRange(Number(event.target.value) as UsageRange)}>
          {usageRanges.map(days => <option key={days} value={days}>Last {days} days</option>)}
        </select>
        <div role="group" aria-label="Chart grouping" className="inline-flex rounded-lg border border-line p-0.5 sm:ml-auto">
          {(["category", "funding"] as const).map(mode => <button key={mode} type="button" aria-pressed={group === mode}
            className={cn("rounded-md px-2.5 py-1.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-brand",
              group === mode ? "bg-surface-3 text-fg" : "text-fg-muted hover:text-fg")}
            onClick={() => setGroup(mode)}>By {mode}</button>)}
        </div>
      </div>
      {!current && <p role="status" className="py-12 text-center text-sm text-fg-muted">Loading credit usage…</p>}
      {current?.error && <p role="alert" className="py-12 text-center text-sm text-fg-muted">{current.error}</p>}
      {report && <>
        <UsageChart key={`${projectId}:${range}:${category}:${group}`} days={days} series={series} />
        {!total && <p className="text-xs text-fg-muted">No credits were spent in this selection.</p>}
      </>}
    </section>
    {report && <section aria-label="Credit breakdown" className="overflow-hidden rounded-xl border border-line bg-surface-2">
      <table className="w-full border-collapse text-left text-sm">
        <thead className="bg-surface-3/50 text-xs text-fg-muted"><tr>
          <th scope="col" className="px-4 py-3 font-medium">Credit breakdown</th>
          <th scope="col" className="px-4 py-3 text-right font-medium">Credits</th>
        </tr></thead>
        <tbody>
          {activeCategories.map(category => {
            const { label, color, description } = categories[category];
            const byFunding = usageFunding.map(source => ({
              source, value: sum(report.days.map(day => day.credits[category][source])),
            }));
            return <tr className="border-t border-line" key={category}>
              <th scope="row" className="px-4 py-3 font-normal">
                <div className="flex items-center gap-2 font-medium text-fg">
                  <UsageDot color={color} />{label}
                  <Tooltip label={description}><button type="button" aria-label={`About ${label.toLowerCase()}`}
                    className="rounded text-fg-subtle hover:text-fg focus-visible:outline-2 focus-visible:outline-brand">
                    <CircleHelp className="size-3.5" aria-hidden />
                  </button></Tooltip>
                </div>
                {byFunding.some(item => item.value > 0) && <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 pl-4 text-xs text-fg-muted">
                  {byFunding.filter(item => item.value > 0).map(({ source, value }) =>
                    <span key={source}>{funding[source].label} · {creditAmount.format(value)}</span>)}
                </div>}
              </th>
              <td className="px-4 py-3 text-right tabular-nums text-fg">{creditAmount.format(sum(byFunding.map(item => item.value)))}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </section>}
    {report && activeCategories.includes("byok") && (category === "byok" || report.byok.minutes > 0 || report.byok.textTokens > 0) &&
      <section aria-label="BYOK activity" className="space-y-3 rounded-xl border border-line bg-surface-2 p-4 sm:p-5">
        <h3 className="text-sm font-semibold text-fg">BYOK activity</h3>
        <dl className="flex flex-wrap gap-x-8 gap-y-3">
          <div><dt className="text-xs text-fg-muted">Active time on settled runs</dt>
            <dd className="mt-1 font-medium tabular-nums text-fg">{runtimeLabel(report.byok.minutes)}</dd></div>
          <div><dt className="text-xs text-fg-muted">Reported text tokens</dt>
            <dd className="mt-1 font-medium tabular-nums text-fg">{report.byok.textTokens.toLocaleString()}</dd></div>
        </dl>
        <p className="text-xs text-fg-muted">Your provider handles text-model billing. Bump charges credits for active build time and any saved images generated by Bump’s image tools.</p>
      </section>}
    <p className="text-xs text-fg-subtle">Credits appear after settlement. For balances and invoices, open workspace Billing.</p>
  </MorePanel>;
}
