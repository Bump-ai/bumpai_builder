"use client";
import * as React from "react";
import { Package, Download, ChevronDown, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/lib/api/client";
import { relativeScanTime } from "@/lib/builder/security-presentation";
import type {
  DependencyAuditState,
  SecurityRepairSelection,
} from "@/types/app-security";
import { FindingBadge } from "./security-findings";
export function DependencyPanel({
  projectId,
  active,
  sourceVersion,
  generationDisabledReason,
  onFix,
}: {
  projectId: string;
  active: boolean;
  sourceVersion: string;
  generationDisabledReason: string | null;
  onFix: (selection: SecurityRepairSelection) => void;
}) {
  const [state, setState] = React.useState<DependencyAuditState | null>(null),
    [open, setOpen] = React.useState(false),
    [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState(""),
    [limit, setLimit] = React.useState(50);
  const mounted = React.useRef(true),
    epoch = React.useRef(0),
    flight = React.useRef(false),
    request = React.useRef<string | null>(null);
  const base = `/api/projects/${projectId}/security/dependencies`;
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      epoch.current++;
    };
  }, []);
  const load = React.useCallback(async () => {
    const id = ++epoch.current;
    try {
      const next = await apiClient.get<DependencyAuditState>(base);
      if (mounted.current && id === epoch.current) {
        setState(next);
        setError("");
      }
    } catch (e) {
      if (mounted.current && id === epoch.current)
        setError(
          e instanceof Error ? e.message : "Dependency report could not load.",
        );
    }
  }, [base]);
  const audit = state?.audit,
    stale =
      !!audit &&
      (audit.stale ||
        Date.now() - new Date(audit.updatedAt).getTime() > 86400000),
    running = audit?.status === "running",
    packages = audit?.report?.packages || [],
    issues = packages.reduce((n, p) => n + p.issues.length, 0);
  React.useEffect(() => {
    if (active) void load();
  }, [active, load, sourceVersion]);
  React.useEffect(() => {
    if (!active || !running) return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [active, running, load]);
  const perform = async (fn: () => Promise<void>) => {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      if (mounted.current)
        setError(e instanceof Error ? e.message : "Dependency request failed.");
    } finally {
      flight.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const scan = () =>
    perform(async () => {
      request.current ??= crypto.randomUUID();
      const result = await apiClient.post(`${base}/scans`, {
        id: request.current,
      });
      request.current = null;
      if (mounted.current) {
        setOpen(true);
        setState((old) => (old ? { ...old, audit: result as any } : null));
      }
      await load();
    });
  const fix = () => {
    if (audit) onFix({ kind: "dependencies", scanId: audit.id });
  };
  const download = () => {
    if (!audit?.report) return;
    const blob = new Blob(
        [
          JSON.stringify(
            {
              schemaVersion: 1,
              scanId: audit.id,
              scannedAt: audit.updatedAt,
              stale,
              ...audit.report,
            },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      ),
      url = URL.createObjectURL(blob),
      link = document.createElement("a");
    link.href = url;
    link.download = "bump-ai-dependency-audit.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <section
      className="overflow-hidden rounded-xl border border-line bg-surface-1"
      aria-label="Project dependencies"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 p-5">
        <div className="flex items-center gap-3">
          <Package className="size-5 shrink-0 text-muted" />
          <div>
            <h3 className="font-semibold text-fg">Project dependencies</h3>
            <p className="mt-1 text-xs text-muted">
              {!state
                ? "Loading dependency status…"
                : !audit
                  ? "Not scanned yet"
                  : audit.status === "running"
                    ? "Checking saved package versions…"
                    : audit.report
                      ? `${packages.length} package${packages.length === 1 ? "" : "s"} · ${issues} known issue${issues === 1 ? "" : "s"}`
                      : "Audit could not complete"}
            </p>
          </div>
        </div>
        <Button
          variant="secondary"
          size="sm"
          aria-expanded={open}
          aria-controls="project-dependency-details"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "Hide" : "Review"}
          <ChevronDown className={`size-3 ${open ? "rotate-180" : ""}`} />
        </Button>
      </header>
      {error && (
        <p role="alert" className="px-5 pb-4 text-sm text-amber-500">
          {error}
          <Button variant="ghost" size="sm" onClick={() => void load()}>
            Retry
          </Button>
        </p>
      )}
      {open && (
        <div
          id="project-dependency-details"
          className="space-y-4 border-t border-line p-5"
        >
          <p className="text-sm text-muted">
            Known vulnerabilities in saved npm package versions. This check uses
            public advisory data, not AI, and never installs or changes
            packages.
          </p>
          {audit && (
            <div className="flex flex-wrap gap-2 text-xs text-muted">
              <time
                dateTime={audit.updatedAt}
                title={new Date(audit.updatedAt).toLocaleString()}
              >
                Last scan {relativeScanTime(audit.updatedAt)}
              </time>
              <span className={stale ? "text-amber-500" : ""}>
                {stale
                  ? "Results need refresh"
                  : audit.status === "completed"
                    ? "Current saved app · refresh at least daily"
                    : ""}
              </span>
              {audit.report?.coverage === "partial" && (
                <span className="text-amber-500">Coverage incomplete</span>
              )}
            </div>
          )}
          {audit?.error && (
            <p
              role="alert"
              className="rounded-lg border border-amber-500/30 p-3 text-sm text-amber-500"
            >
              {audit.error}
            </p>
          )}
          {!audit && (
            <p className="text-sm text-muted">
              Scan dependencies to inspect the latest saved app. Public npm
              package names and exact versions are sent to the npm advisory
              service; source, secrets and customer data are excluded.
            </p>
          )}
          {audit?.report && (
            <>
              <div
                className="max-h-[18.5rem] overflow-auto overscroll-contain rounded-lg border border-line"
                tabIndex={0}
                role="region"
                aria-label="Scrollable dependency packages"
              >
                <table
                  className="w-full text-left text-xs"
                  aria-label="Project dependencies and known issues"
                >
                  <thead className="sticky top-0 z-10 border-b border-line bg-canvas text-muted">
                    <tr>
                      <th className="p-3">Dependency name</th>
                      <th className="p-3">Version</th>
                      <th className="p-3">Known issues</th>
                    </tr>
                  </thead>
                  <tbody>
                    {packages.slice(0, limit).map((p) => (
                      <tr
                        key={p.name + "@" + p.version}
                        className="h-16 border-b border-line last:border-0"
                      >
                        <th className="max-w-[190px] p-3 align-top font-normal">
                          <code className="break-all text-fg">{p.name}</code>
                          <span className="mt-1 block text-[10px] text-muted">
                            {p.direct ? "Direct" : "Transitive"} · {p.scope}
                          </span>
                        </th>
                        <td className="p-3 align-top font-mono text-muted">
                          {p.version}
                        </td>
                        <td className="max-w-[240px] p-3 align-top">
                          {!p.checked ? (
                            <span className="text-amber-500">Unverified</span>
                          ) : !p.issues.length ? (
                            <span className="text-muted">No known issues</span>
                          ) : (
                            <details>
                              <summary className="cursor-pointer">
                                <span className="inline-flex flex-wrap gap-1">
                                  {[
                                    "critical",
                                    "high",
                                    "moderate",
                                    "low",
                                    "info",
                                  ].map((severity) => {
                                    const count = p.issues.filter(
                                      (i) => i.severity === severity,
                                    ).length;
                                    return count ? (
                                      <span
                                        key={severity}
                                        className="inline-flex items-center gap-1"
                                      >
                                        {count}
                                        <FindingBadge severity={severity} />
                                      </span>
                                    ) : null;
                                  })}
                                </span>
                              </summary>
                              <ul className="mt-2 space-y-3">
                                {p.issues.map((i) => (
                                  <li
                                    key={i.id}
                                    className="break-words text-muted"
                                  >
                                    <span className="block font-medium text-fg">
                                      {i.title}
                                    </span>
                                    <span>Affected: {i.range}</span>
                                    {i.url && (
                                      <a
                                        href={i.url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="mt-1 block underline"
                                      >
                                        View advisory
                                      </a>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!packages.length && (
                <p className="text-sm text-muted">
                  No eligible package entries were found. Review the coverage
                  notes.
                </p>
              )}
              {packages.length > limit && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setLimit((n) => n + 100)}
                >
                  Show more packages ({packages.length - limit} remaining)
                </Button>
              )}
              <details className="text-xs text-muted">
                <summary className="cursor-pointer font-medium">
                  Dependency audit scope
                </summary>
                <ul className="mt-2 list-disc space-y-2 pl-4">
                  {audit.report.limitations.map((text, i) => (
                    <li key={i}>{text}</li>
                  ))}
                </ul>
              </details>
            </>
          )}
          <div className="flex flex-wrap gap-2">
            {!!issues && (
              <Button
                variant="secondary"
                size="sm"
                disabled={
                  !state?.canManage ||
                  busy ||
                  running ||
                  stale ||
                  !!generationDisabledReason
                }
                onClick={() => void fix()}
              >
                Try to fix all dependency issues
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              disabled={!audit?.report}
              onClick={download}
            >
              <Download className="size-3" />
              Download list
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={
                !state?.canManage ||
                busy ||
                running ||
                !!generationDisabledReason
              }
              onClick={() => void scan()}
            >
              <RefreshCw
                className={`size-3 ${busy || running ? "animate-spin" : ""}`}
              />
              {busy || running ? "Scanning dependencies…" : "Scan dependencies"}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
