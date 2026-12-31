"use client";

import * as React from "react";
import { Check, Loader2, X } from "lucide-react";
import { checkSubdomain } from "@/lib/api/builder";
import { cn } from "@/lib/utils";
import { PUBLISHED_ADDRESS_PREFIX, PUBLISHED_ADDRESS_SUFFIX } from "@/lib/published-address";

export type SubdomainStatus = "idle" | "checking" | "available" | "taken";

export function sanitizeSubdomain(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 50);
}

/** Pre-publish subdomain field with debounced availability check (docs: SubdomainInput). */
export function SubdomainInput({
  value,
  onChange,
  onStatusChange,
}: {
  value: string;
  onChange: (v: string) => void;
  onStatusChange: (s: SubdomainStatus) => void;
}) {
  const [status, setStatus] = React.useState<SubdomainStatus>("idle");
  const [suggestion, setSuggestion] = React.useState<string | null>(null);

  React.useEffect(() => {
    onStatusChange(status);
  }, [status, onStatusChange]);

  React.useEffect(() => {
    const v = value.trim();
    if (v.length < 3) {
      setStatus("idle");
      setSuggestion(null);
      return;
    }
    setStatus("checking");
    const t = setTimeout(async () => {
      const res = await checkSubdomain(v);
      setStatus(res.available ? "available" : "taken");
      setSuggestion(res.suggestion ?? null);
    }, 500);
    return () => clearTimeout(t);
  }, [value]);

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="subdomain" className="text-sm font-medium text-fg-muted">
        Subdomain
      </label>
      <div
        className={cn(
          "flex items-center rounded-md border bg-surface-2 pr-3 transition-[border-color,box-shadow]",
          "focus-within:ring-2 focus-within:ring-brand/25",
          status === "taken" ? "border-danger focus-within:border-danger" : "border-line-strong focus-within:border-brand",
        )}
      >
        {PUBLISHED_ADDRESS_PREFIX && <span className="shrink-0 pl-3 text-xs text-fg-subtle">{PUBLISHED_ADDRESS_PREFIX}</span>}
        <input
          id="subdomain"
          value={value}
          onChange={(e) => onChange(sanitizeSubdomain(e.target.value))}
          placeholder="my-app"
          className="h-9 min-w-0 flex-1 bg-transparent px-3 text-sm text-fg outline-none placeholder:text-fg-subtle"
        />
        <span className="shrink-0 text-sm text-fg-subtle">{PUBLISHED_ADDRESS_SUFFIX}</span>
        <span className="ml-2 shrink-0">
          {status === "checking" && <Loader2 className="size-4 animate-spin text-fg-subtle" />}
          {status === "available" && <Check className="size-4 text-success" />}
          {status === "taken" && <X className="size-4 text-danger-text" />}
        </span>
      </div>
      {value.trim().length > 0 && value.trim().length < 3 && (
        <p className="text-xs text-fg-subtle">At least 3 characters required.</p>
      )}
      {status === "taken" && (
        <p className="text-xs text-danger-text">
          That subdomain is taken.
          {suggestion && (
            <button type="button" onClick={() => onChange(suggestion)} className="ml-1 font-medium text-brand-text hover:underline">
              Try {suggestion}?
            </button>
          )}
        </p>
      )}
    </div>
  );
}
