"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export const creditAmount = new Intl.NumberFormat(undefined, { maximumFractionDigits: 5 });
const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeZone: "UTC" });

export type UsageSeries = { key: string; label: string; color: string };
type PlotDay = { date: string; values: number[]; total: number };

function axisMax(peak: number) {
  if (!peak) return 1;
  const power = 10 ** Math.floor(Math.log10(peak));
  return ([1, 2, 4, 8, 10].find(step => step * power >= peak) ?? 10) * power;
}

export function UsageDot({ color }: { color: string }) {
  return <span aria-hidden className={cn("size-2 shrink-0 rounded-full", color)} />;
}

export function UsageChart({ days, series }: { days: PlotDay[]; series: UsageSeries[] }) {
  const [hovered, setHovered] = React.useState<number>();
  const [focused, setFocused] = React.useState<number>();
  const [pinned, setPinned] = React.useState<number>();
  const active = hovered ?? focused ?? pinned;
  const selection = active === undefined ? undefined : days[active];
  const max = axisMax(Math.max(0, ...days.map(day => day.total)));
  const top = creditAmount.format(max);
  const half = creditAmount.format(max / 2);
  const ticks = [top, half === "0" || half === top ? "" : half, "0"];
  const labelEvery = Math.ceil(days.length / 5);

  return <figure aria-label="Daily credit usage" className="min-w-0">
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 sm:gap-x-3">
      <div aria-hidden className="flex h-48 flex-col justify-between text-right text-[11px] tabular-nums text-fg-subtle sm:h-56">
        {ticks.map((tick, index) => <span key={index}>{tick}</span>)}
      </div>
      <div className="min-w-0">
        <div className="relative h-48 sm:h-56" onMouseLeave={() => setHovered(undefined)}>
          <div className="pointer-events-none absolute inset-0 flex flex-col justify-between" aria-hidden>
            {ticks.map((_, index) => <span key={index} className="border-t border-line/70" />)}
          </div>
          <div className="relative flex h-full" role="group" aria-label="Daily credit bars. Use arrow keys to explore dates.">
            {days.map((day, index) => {
              const date = fullDate.format(new Date(day.date));
              return <button key={day.date} type="button"
                tabIndex={index === (focused ?? pinned ?? days.length - 1) ? 0 : -1}
                aria-label={`${date}, ${creditAmount.format(day.total)} credits`}
                aria-pressed={pinned === index}
                className={cn("flex min-w-0 flex-1 items-end justify-center rounded-sm focus-visible:outline-2 focus-visible:outline-brand",
                  active === index && "bg-surface-3/70")}
                onMouseEnter={() => setHovered(index)}
                onFocus={() => setFocused(index)}
                onBlur={() => setFocused(undefined)}
                onClick={() => setPinned(current => current === index ? undefined : index)}
                onKeyDown={event => {
                  if (event.key === "Escape") {
                    setPinned(undefined);
                    setHovered(undefined);
                    setFocused(undefined);
                    return;
                  }
                  const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: days.length - 1 }[event.key];
                  if (next === undefined) return;
                  event.preventDefault();
                  setHovered(undefined);
                  const button = event.currentTarget.parentElement?.children[Math.max(0, Math.min(days.length - 1, next))];
                  if (button instanceof HTMLButtonElement) button.focus();
                }}>
                <span aria-hidden className="flex w-[72%] max-w-10 flex-col-reverse overflow-hidden rounded-t-[3px]"
                  style={{ height: `${day.total / max * 100}%` }}>
                  {series.map(({ key, color }, slot) => day.values[slot] > 0 &&
                    <span key={key} className={color} style={{ flex: day.values[slot] }} />)}
                </span>
              </button>;
            })}
          </div>
          {selection && active !== undefined && <div role="status"
            className="pointer-events-none absolute top-2 z-10 w-64 max-w-full rounded-lg border border-line bg-surface-1 p-3 text-xs text-fg shadow-overlay"
            style={{ left: `clamp(0px, calc(${(active + 0.5) / days.length * 100}% - 8rem), max(0px, calc(100% - 16rem)))` }}>
            <p className="font-semibold">{fullDate.format(new Date(selection.date))}</p>
            <dl className="mt-2 space-y-1.5">
              {series.map(({ key, label, color }, index) => <div key={key} className="flex justify-between gap-3">
                <dt className="flex items-center gap-2 text-fg-muted"><UsageDot color={color} />{label}</dt>
                <dd className="tabular-nums">{creditAmount.format(selection.values[index])}</dd>
              </div>)}
              <div className="flex justify-between gap-3 border-t border-line pt-1.5 font-medium">
                <dt>Total credits</dt><dd className="tabular-nums">{creditAmount.format(selection.total)}</dd>
              </div>
            </dl>
          </div>}
        </div>
        <div aria-hidden className="relative mt-2 h-4 text-[11px] text-fg-subtle">
          {days.map((day, index) => index % labelEvery === 0 &&
            <span key={day.date} className="absolute -translate-x-1/2 whitespace-nowrap first:translate-x-0"
              style={{ left: `${index / days.length * 100}%` }}>{shortDate.format(new Date(day.date))}</span>)}
        </div>
      </div>
    </div>
    <figcaption className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-xs text-fg-muted">
      {series.map(({ key, label, color }) => <span className="flex items-center gap-1.5" key={key}><UsageDot color={color} />{label}</span>)}
    </figcaption>
  </figure>;
}
