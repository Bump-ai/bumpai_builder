"use client";

import * as React from "react";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import type { BuilderMode } from "@/types";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const OPTIONS: Array<{ value: BuilderMode; label: string; description: string }> = [
  { value: "build", label: "Build", description: "Make changes directly" },
  { value: "plan", label: "Plan", description: "Discuss before building" },
];

export function ModeSelector({
  value,
  onChange,
  disabled = false,
  placement = "down",
  align = "end",
}: {
  value: BuilderMode;
  onChange: (value: BuilderMode) => void;
  disabled?: boolean;
  placement?: "up" | "down";
  align?: "start" | "end";
}) {
  const [open, setOpen] = React.useState(false);
  const current = OPTIONS.find((option) => option.value === value) ?? OPTIONS[0];

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        onChange(value === "build" ? "plan" : "build");
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onChange, value]);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          disabled={disabled}
          className="inline-flex h-8 min-w-16 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand sm:min-w-[4.5rem] sm:px-2"
          title={current.description}
        >
          <span>{current.label}</span>
          {placement === "up"
            ? <ChevronUp className="size-3.5" />
            : <ChevronDown className="size-3.5" />}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label="Prompt mode"
        side={placement === "up" ? "top" : "bottom"}
        align={align}
        sideOffset={8}
        collisionPadding={12}
        className="w-56 max-w-[calc(100vw-1.5rem)]"
      >
        {OPTIONS.map((option) => (
          <DropdownMenuItem
            key={option.value}
            onSelect={() => onChange(option.value)}
            className={cn(
              "items-start",
              value === option.value && "bg-surface-3",
            )}
          >
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-fg">{option.label}</span>
              <span className="block text-xs font-normal text-fg-subtle">{option.description}</span>
            </span>
            {value === option.value && <Check className="mt-0.5 size-4 shrink-0 text-fg-muted" />}
          </DropdownMenuItem>
        ))}
          <div className="mt-1 border-t border-line px-2.5 pt-2 text-[11px] text-fg-subtle">
            Switch modes with <kbd className="rounded border border-line bg-surface-3 px-1 py-0.5 font-sans text-[10px]">Alt</kbd> <kbd className="rounded border border-line bg-surface-3 px-1 py-0.5 font-sans text-[10px]">P</kbd>
          </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
