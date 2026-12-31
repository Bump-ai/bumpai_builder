"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export const CompactSelectorTrigger = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    icon: React.ReactNode;
    label: string;
    showLabel?: boolean;
  }
>(function CompactSelectorTrigger(
  { icon, label, showLabel = false, className, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      title={label}
      className={cn(
        "group/selector inline-flex h-8 max-w-48 shrink-0 items-center overflow-hidden rounded-md border border-line bg-surface-2 text-xs font-medium text-fg-muted transition-[max-width,background-color,color] duration-200",
        "hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
        "disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <span className="grid size-[1.875rem] shrink-0 place-items-center [&_svg]:size-3.5 sm:size-8">
        {icon}
      </span>
      <span className={cn("truncate whitespace-nowrap transition-[max-width,padding,opacity] duration-200", showLabel ? "max-w-44 pr-2 opacity-100" : "max-w-0 opacity-0 sm:group-hover/selector:max-w-36 sm:group-hover/selector:pr-2 sm:group-hover/selector:opacity-100 sm:group-focus-within/selector:max-w-36 sm:group-focus-within/selector:pr-2 sm:group-focus-within/selector:opacity-100")}>
        {label}
      </span>
    </button>
  );
});
