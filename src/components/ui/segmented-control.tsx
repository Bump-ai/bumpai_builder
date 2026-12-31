"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { Tooltip } from "./tooltip";

export interface SegmentOption {
  value: string;
  label?: string;
  labelClassName?: string;
  icon?: React.ReactNode;
  tooltip?: string;
  disabled?: boolean;
  onClick?: () => void;
}

/**
 * A single flat cluster of controls sharing one treatment.
 * Selected segment = raised surface + weighted label. No pill wash.
 */
export function SegmentedControl({
  options,
  value,
  onValueChange,
  className,
  size = "default",
}: {
  options: SegmentOption[];
  value?: string;
  onValueChange?: (v: string) => void;
  className?: string;
  size?: "sm" | "default";
}) {
  return (
    <div
      role="tablist"
      className={cn(
        "inline-flex items-center gap-0.5 border border-line bg-surface-1",
        size === "sm" ? "rounded-lg p-0.5" : "rounded-lg p-1",
        className,
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        const btn = (
          <button
            key={opt.value}
            role="tab"
            aria-selected={active}
            aria-label={opt.label ?? opt.tooltip}
            disabled={opt.disabled}
            onClick={() => {
              opt.onClick?.();
              onValueChange?.(opt.value);
            }}
            className={cn(
              "inline-flex items-center rounded-md border font-medium transition-[background-color,border-color,color] duration-150 ease-out disabled:opacity-50",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
              size === "sm"
                ? "h-7 gap-1.5 px-2 text-xs [&_svg]:size-3.5"
                : "h-8 gap-2 px-3 text-sm [&_svg]:size-4",
              active
                ? "border-line-strong bg-surface-3 font-semibold text-fg"
                : "border-transparent text-fg-subtle hover:bg-surface-2 hover:text-fg",
            )}
          >
            {opt.icon}
            {opt.label && <span className={opt.labelClassName}>{opt.label}</span>}
          </button>
        );
        return opt.tooltip ? (
          <Tooltip key={opt.value} label={opt.tooltip}>
            {btn}
          </Tooltip>
        ) : (
          btn
        );
      })}
    </div>
  );
}
