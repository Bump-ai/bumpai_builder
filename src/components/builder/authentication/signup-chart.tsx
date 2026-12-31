"use client";
import * as React from "react";
export type SignupBucket = { date: string; count: number };
export function SignupChart({
  buckets,
  days,
}: {
  buckets: SignupBucket[];
  days: number;
}) {
  const plot = React.useRef<HTMLDivElement>(null),
    frame = React.useRef<number | null>(null),
    buttons = React.useRef<Array<HTMLButtonElement | null>>([]);
  const [active, setActive] = React.useState<{
      index: number;
      x: number;
      y: number;
      focus?: boolean;
    } | null>(null),
    [width, setWidth] = React.useState(0),
    [pinned, setPinned] = React.useState(false),
    [tooltipHeight, setTooltipHeight] = React.useState(72);
  const tooltip = React.useRef<HTMLDivElement>(null);
  const id = React.useId();
  React.useEffect(() => {
    setActive(null);
    setPinned(false);
  }, [buckets, days]);
  React.useEffect(() => {
    const node = plot.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      setWidth(node.clientWidth);
      setActive(null);
    });
    observer.observe(node);
    setWidth(node.clientWidth);
    return () => {
      observer.disconnect();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, []);
  const move = (index: number, event: React.PointerEvent) => {
    if (pinned || event.pointerType === "touch") return;
    const bounds = plot.current!.getBoundingClientRect(),
      next = {
        index,
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      };
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      setActive(next);
      frame.current = null;
    });
  };
  const max = Math.max(4, ...buckets.map((bucket) => bucket.count)),
    step = Math.max(1, Math.ceil(max / 4)),
    ceiling = step * 4;
  const tooltipWidth = Math.max(1, Math.min(160, width - 16));
  React.useLayoutEffect(() => {
    const node = tooltip.current;
    if (!node) return;
    const observer = new ResizeObserver(() =>
      setTooltipHeight(node.clientHeight),
    );
    observer.observe(node);
    setTooltipHeight(node.clientHeight);
    return () => observer.disconnect();
  }, [active?.index, tooltipWidth]);
  const left = active
    ? Math.max(8, Math.min(width - tooltipWidth - 8, active.x + 12))
    : 8;
  const top = active
    ? Math.max(
        4,
        Math.min(
          176 - tooltipHeight - 4,
          active.y + 12 + tooltipHeight > 172
            ? active.y - tooltipHeight - 12
            : active.y + 12,
        ),
      )
    : 4;
  return (
    <>
      <div className="mt-6 grid grid-cols-[2rem_1fr] gap-2">
        <div
          aria-hidden="true"
          className="flex h-44 flex-col justify-between pb-0 text-right text-xs text-fg-muted"
        >
          {[4, 3, 2, 1, 0].map((tick) => (
            <span key={tick}>{tick * step}</span>
          ))}
        </div>
        <div
          ref={plot}
          role="group"
          aria-label={`${buckets.reduce((total, bucket) => total + bucket.count, 0)} signups in ${days} days`}
          className="relative flex h-44 select-none items-end border-b border-line"
          onPointerLeave={() => {
            if (!pinned && !active?.focus) setActive(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setPinned(false);
              setActive(null);
            }
          }}
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex flex-col justify-between"
          >
            {[0, 1, 2, 3, 4].map((tick) => (
              <span key={tick} className="border-t border-line/60" />
            ))}
          </div>
          {buckets.map((bucket, index) => (
            <button
              key={bucket.date}
              ref={(node) => {
                buttons.current[index] = node;
              }}
              type="button"
              aria-label={`${bucket.date}: ${bucket.count} new users`}
              aria-describedby={active?.index === index ? id : undefined}
              className={`relative flex h-full min-w-0 flex-1 items-end px-px focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand ${active?.index === index ? "bg-surface-3" : ""}`}
              onPointerEnter={(event) => move(index, event)}
              onPointerMove={(event) => move(index, event)}
              onFocus={() => {
                const bounds = buttons.current[index]?.getBoundingClientRect(),
                  parent = plot.current?.getBoundingClientRect();
                if (bounds && parent)
                  setActive({
                    index,
                    x: bounds.left - parent.left + bounds.width / 2,
                    y: 40,
                    focus: true,
                  });
              }}
              onBlur={() => {
                if (!pinned) setActive(null);
              }}
              onClick={(event) => {
                if (event.detail === 0) return;
                const node = buttons.current[index]!,
                  bounds = node.getBoundingClientRect(),
                  parent = plot.current!.getBoundingClientRect();
                setActive({
                  index,
                  x: bounds.left - parent.left + bounds.width / 2,
                  y: 40,
                });
                setPinned((value) => !value);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                  event.preventDefault();
                  buttons.current[
                    Math.max(
                      0,
                      Math.min(
                        buckets.length - 1,
                        index + (event.key === "ArrowRight" ? 1 : -1),
                      ),
                    )
                  ]?.focus();
                }
              }}
            >
              <span
                className="pointer-events-none w-full bg-brand"
                style={{ height: `${(bucket.count / ceiling) * 100}%` }}
              />
            </button>
          ))}
          {active && buckets[active.index] && (
            <div
              ref={tooltip}
              id={id}
              role="tooltip"
              className="pointer-events-none absolute z-20 rounded-md border border-line bg-surface-1 p-3 text-xs shadow-overlay"
              style={{ left, top, width: tooltipWidth }}
            >
              <p className="font-semibold">
                {new Date(
                  `${buckets[active.index].date}T00:00:00Z`,
                ).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                  timeZone: "UTC",
                })}
              </p>
              <p className="mt-2 flex justify-between gap-4 text-fg-muted">
                New users{" "}
                <strong className="text-fg">
                  {buckets[active.index].count}
                </strong>
              </p>
            </div>
          )}
        </div>
      </div>
      <div
        aria-hidden="true"
        className="ml-10 mt-2 flex justify-between text-xs text-fg-muted"
      >
        {buckets
          .filter(
            (_, index) =>
              index === 0 ||
              index === buckets.length - 1 ||
              (buckets.length <= 7 && index % 2 === 0),
          )
          .map((bucket) => (
            <span key={bucket.date}>
              {new Date(`${bucket.date}T00:00:00Z`).toLocaleDateString(
                undefined,
                { month: "short", day: "numeric", timeZone: "UTC" },
              )}
            </span>
          ))}
      </div>
      <p className="mt-2 text-right text-xs text-fg-muted">
        UTC · Tap a day to pin its count
      </p>
      <details className="mt-3 text-xs text-fg-muted">
        <summary>Daily signup counts</summary>
        <ul>
          {buckets.map((bucket) => (
            <li key={bucket.date}>
              {bucket.date}: {bucket.count}
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}
