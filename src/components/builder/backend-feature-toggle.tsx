"use client";

import * as React from "react";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";

export function BackendFeatureToggle({ title, description, checked, onCheckedChange, disabled, busy }: {
  title: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  const id = React.useId();
  return <div className="flex w-full max-w-3xl items-start justify-between gap-5 rounded-lg border border-line bg-surface-1 p-5">
    <div className="min-w-0">
      <label htmlFor={id} className="cursor-pointer text-sm font-semibold text-fg">{title}</label>
      <p id={`${id}-description`} className="mt-1 text-sm leading-relaxed text-fg-muted">{description}</p>
      {busy && <p role="status" className="mt-2 flex items-center gap-2 text-xs text-fg-muted"><Spinner /> Preparing setup…</p>}
    </div>
    <Switch id={id} aria-describedby={`${id}-description`} checked={checked} onCheckedChange={onCheckedChange} disabled={disabled || busy} className="mt-0.5" />
  </div>;
}
