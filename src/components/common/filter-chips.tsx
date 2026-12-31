"use client";

import { cn } from "@/lib/utils";

/**
 * Horizontal filter chips (used by support, docs, and video surfaces). Selected
 * state uses weight + a brand-soft fill rather than a filled primary, so a
 * surface never gains multiple primaries. Rounded-md, never a capsule.
 *
 * Hover feedback is a surface lightness step + a stronger hairline — the
 * system's depth mechanism (design_system §6.1); buttons never take a shadow
 * (§6.2). `surface-3` is the documented secondary-button hover fill (§1.3), and
 * it steps clearly in BOTH themes (light 100%→92%, dark 9%→15%). Unselected
 * chips sit at the 500 UI default weight so the 600 selected weight reads as a
 * distinct state (§2.3), not just a colour change.
 */
export function FilterChips<T extends string>({
  options,
  value,
  onChange,
  className,
  ariaLabel,
}: {
  options: readonly T[] | readonly { label: string; value: T }[];
  value: T;
  onChange: (v: T) => void;
  className?: string;
  ariaLabel?: string;
}) {
  const normalized = options.map((o) => (typeof o === "string" ? { label: o, value: o } : o));
  return (
    <div role="group" aria-label={ariaLabel} className={cn("flex flex-wrap items-center gap-2", className)}>
      {normalized.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              "rounded-md border px-3 py-1.5 text-sm transition-[background-color,border-color,color] duration-150 ease-out",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
              active
                ? "border-brand bg-brand-soft font-semibold text-brand-text"
                : "border-line bg-surface-1 font-medium text-fg-muted hover:border-line-strong hover:bg-surface-3 hover:text-fg",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
