"use client";
import * as React from "react";
import { ChevronDown, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import type { SecurityFinding, ScanCategory } from "@/types/app-security";
const areas: Record<ScanCategory, { title: string; description: string }> = {
  authorization: {
    title: "Access control & permissions",
    description:
      "Keep private data and actions available to the intended people.",
  },
  sensitive_data: {
    title: "Personal & sensitive data",
    description: "Review who can see personal information and shared records.",
  },
  secrets: {
    title: "Secrets & credentials",
    description:
      "Keep API keys and sensitive credentials out of application code.",
  },
  authentication: {
    title: "Authentication & account security",
    description: "Protect sign-in and account boundaries.",
  },
  input: {
    title: "Unsafe input & injection",
    description: "Review untrusted input and communication boundaries.",
  },
  database: {
    title: "Database integrity",
    description: "Review database definitions, isolation and access controls.",
  },
  functional: {
    title: "Application logic",
    description:
      "Review behavior that can mislead users or weaken expected workflows.",
  },
  coverage: {
    title: "Unverified security checks",
    description: "See which intended behaviors still need evidence.",
  },
};
export function FindingBadge({ severity }: { severity: string }) {
  return (
    <span
      className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-medium capitalize ${severity === "critical" ? "bg-red-500/15 text-red-500" : severity === "warning" || severity === "high" ? "bg-amber-500/15 text-amber-500" : "bg-surface-2 text-muted"}`}
    >
      {severity}
    </span>
  );
}
function Selection({
  label,
  items,
  selected,
  onSelect,
  disabled,
}: {
  label: string;
  items: string[];
  selected: string[];
  onSelect: (ids: string[]) => void;
  disabled: boolean;
}) {
  const count = items.filter((id) => selected.includes(id)).length;
  return (
    <input
      type="checkbox"
      aria-label={label}
      disabled={disabled}
      checked={count === items.length && count > 0}
      ref={(node) => {
        if (node) node.indeterminate = count > 0 && count < items.length;
      }}
      onChange={(event) =>
        onSelect(
          event.target.checked
            ? [...new Set([...selected, ...items])]
            : selected.filter((id) => !items.includes(id)),
        )
      }
      className="size-4 shrink-0 accent-violet-500"
    />
  );
}
export function SecurityFindings({
  findings,
  selected,
  onSelect,
  onPrepare,
  disabled,
  busy,
}: {
  findings: SecurityFinding[];
  selected: string[];
  onSelect: (ids: string[]) => void;
  onPrepare: (ids: string[]) => void;
  disabled: boolean;
  busy: boolean;
}) {
  const [expanded, setExpanded] = React.useState<ScanCategory[]>([]),
    [detail, setDetail] = React.useState<SecurityFinding | null>(null);
  const prefix = React.useId();
  return (
    <section
      className="overflow-hidden rounded-xl border border-line"
      aria-label="Security findings"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-4">
        <div className="flex items-center gap-3">
          <ShieldAlert className="size-4 text-muted" />
          <h3 className="font-semibold text-fg">
            {findings.length} security finding{findings.length === 1 ? "" : "s"}
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!!selected.length && (
            <>
              <span role="status" className="text-xs text-muted">
                {selected.length} of {findings.length} selected
              </span>
              <Button variant="ghost" size="sm" onClick={() => onSelect([])}>
                Clear selection
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={disabled || busy}
                onClick={() => onPrepare(selected)}
              >
                Try to fix selected ({selected.length})
              </Button>
            </>
          )}
          {!selected.length && (
            <Button
              variant="secondary"
              size="sm"
              disabled={disabled || busy || !findings.length}
              onClick={() => onPrepare(findings.map((f) => f.id))}
            >
              Try to fix all
            </Button>
          )}
          <Selection
            label="Select all findings"
            items={findings.map((f) => f.id)}
            selected={selected}
            onSelect={onSelect}
            disabled={disabled || busy || !findings.length}
          />
        </div>
      </header>
      {!findings.length && (
        <p className="p-5 text-sm text-muted">
          No findings in the completed checks. Review coverage before relying on
          this result.
        </p>
      )}
      <div
        className="max-h-72 overflow-y-auto overscroll-contain"
        tabIndex={0}
        role="region"
        aria-label="Scrollable security findings"
      >
        {(
          Object.entries(areas) as [
            ScanCategory,
            (typeof areas)[ScanCategory],
          ][]
        ).map(([category, area]) => {
          const items = findings.filter((f) => f.category === category);
          if (!items.length) return null;
          const open = expanded.includes(category),
            id = `${prefix}-${category}`;
          return (
            <div key={category} className="border-b border-line last:border-0">
              <div className="flex items-center gap-3 bg-surface-1 px-4 py-3">
                <button
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  aria-expanded={open}
                  aria-controls={id}
                  onClick={() =>
                    setExpanded((old) =>
                      open
                        ? old.filter((c) => c !== category)
                        : [...old, category],
                    )
                  }
                >
                  <ChevronDown
                    className={`size-4 shrink-0 text-muted transition-transform ${open ? "" : "-rotate-90"}`}
                  />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-fg">
                        {area.title}
                      </span>
                      {["critical", "warning", "info"].map((severity) => {
                        const n = items.filter(
                          (f) => f.severity === severity,
                        ).length;
                        return n ? (
                          <span
                            key={severity}
                            className="inline-flex items-center gap-1 text-xs text-muted"
                          >
                            {n}
                            <FindingBadge severity={severity} />
                          </span>
                        ) : null;
                      })}
                    </span>
                  </span>
                </button>
                <Selection
                  label={`Select all findings in ${area.title}`}
                  items={items.map((f) => f.id)}
                  selected={selected}
                  onSelect={onSelect}
                  disabled={disabled || busy}
                />
              </div>
              <div id={id} hidden={!open}>
                {items.map((f) => (
                  <article
                    key={f.id}
                    className="flex min-h-16 items-start gap-3 border-t border-line px-4 py-3 sm:pl-8"
                  >
                    <input
                      type="checkbox"
                      aria-label={`Select ${f.title}`}
                      checked={selected.includes(f.id)}
                      disabled={disabled || busy}
                      onChange={(event) =>
                        onSelect(
                          event.target.checked
                            ? [...selected, f.id]
                            : selected.filter((id) => id !== f.id),
                        )
                      }
                      className="mt-1 size-4 shrink-0 accent-violet-500"
                    />
                    <div className="min-w-0 flex-1">
                      <details className="group/finding">
                        <summary className="flex cursor-pointer list-none items-start gap-2 text-left text-sm font-medium text-fg [&::-webkit-details-marker]:hidden">
                          <ChevronDown className="mt-1 size-3 shrink-0 -rotate-90 text-muted transition-transform group-open/finding:rotate-0" />
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="line-clamp-2 break-words text-sm font-medium text-fg">
                              {f.title}
                            </span>
                            <FindingBadge severity={f.severity} />
                          </span>
                        </summary>
                        <span className="mt-2 block break-words text-xs text-muted">
                          {f.impact}
                        </span>
                        <span className="mt-2 block break-all text-[11px] text-muted">
                          {f.confidence === "review"
                            ? "Needs review"
                            : "Observed"}
                          {f.path
                            ? ` · ${f.path}${f.line ? ":" + f.line : ""}`
                            : f.table
                              ? ` · ${f.table}`
                              : ""}
                        </span>
                        <button
                          className="mt-2 text-xs text-fg underline"
                          aria-label={`Open finding details: ${f.title}`}
                          onClick={() => setDetail(f)}
                        >
                          View evidence and suggested fix
                        </button>
                      </details>
                      <Button
                        className="mt-2 sm:hidden"
                        variant="secondary"
                        size="sm"
                        disabled={disabled || busy}
                        onClick={() => onPrepare([f.id])}
                      >
                        Try to fix
                      </Button>
                    </div>
                    <Button
                      className="hidden shrink-0 sm:inline-flex"
                      variant="secondary"
                      size="sm"
                      aria-label={`Try to fix: ${f.title}`}
                      disabled={disabled || busy}
                      onClick={() => onPrepare([f.id])}
                    >
                      Try to fix
                    </Button>
                  </article>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <Dialog
        open={detail !== null}
        onOpenChange={(open) => {
          if (!open) setDetail(null);
        }}
      >
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{detail?.title}</DialogTitle>
            <DialogDescription>
              {detail?.confidence === "review"
                ? "This is a review finding, not a confirmed exploit. Verify it against your app's intended behavior."
                : "Observed evidence from the completed checks."}
            </DialogDescription>
          </DialogHeader>
          {detail && (
            <div className="space-y-5 break-words text-sm text-muted">
              <FindingBadge severity={detail.severity} />
              {[
                ["What could happen", detail.impact],
                ["Evidence", detail.evidence],
                ["Suggested review", detail.recommendation],
                [
                  "Source location",
                  detail.path
                    ? `${detail.path}${detail.line ? ":" + detail.line : ""}`
                    : detail.table || "App configuration",
                ],
              ].map(([title, text]) => (
                <section key={title}>
                  <h4 className="mb-2 font-medium text-fg">{title}</h4>
                  <p className="whitespace-pre-wrap">{text}</p>
                </section>
              ))}
              <Button
                disabled={disabled || busy}
                onClick={() => {
                  setDetail(null);
                  onPrepare([detail.id]);
                }}
              >
                Try to fix
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
