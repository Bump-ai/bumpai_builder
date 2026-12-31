"use client";
import * as React from "react";
import { apiClient, ApiError } from "@/lib/api/client";
import { authenticatedBuilderFetch } from "@/lib/api/authenticated-fetch";
import { Button } from "@/components/ui/button";
type Operation = {
  id: string;
  kind: string;
  status: string;
  phase: string;
  errorCode?: string;
  downloadReady: boolean;
  createdAt: string;
  result?: { safetyBackupId?: string };
};
export function BackendOperations({
  base,
  revision,
  onCompleted,
  onlyKinds,
}: {
  base: string;
  revision: number;
  onCompleted: () => void;
  onlyKinds?:string[];
}) {
  const [items, setItems] = React.useState<Operation[]>([]),
    [error, setError] = React.useState(""),
    [busy, setBusy] = React.useState<string | null>(null);
  const seen = React.useRef(new Set<string>()),
    callback = React.useRef(onCompleted);
  callback.current = onCompleted;
  React.useEffect(() => {
    let live = true,
      timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const value = await apiClient.get<{ operations: Operation[] }>(
          `${base}/operations`,
        );
        if (!live) return;
        setItems(value.operations);
        setError("");
        for (const operation of value.operations)
          if (
            operation.status === "succeeded" &&
            !seen.current.has(operation.id)
          ) {
            seen.current.add(operation.id);
            callback.current();
          }
        timer = setTimeout(
          () => void load(),
          value.operations.some((operation) =>
            ["queued", "running"].includes(operation.status),
          )
            ? 2000
            : 15000,
        );
      } catch (reason) {
        if (!live) return;
        setItems([]);
        setError(
          reason instanceof Error
            ? reason.message
            : "Could not load operations.",
        );
        if (!(reason instanceof ApiError && [401, 403].includes(reason.status)))
          timer = setTimeout(() => void load(), 15000);
      }
    }
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [base, revision]);
  async function download(operation: Operation) {
    setBusy(operation.id);
    setError("");
    try {
      const response = await authenticatedBuilderFetch(
        `${base}/operations/${operation.id}/download`,
        { cache: "no-store" },
      );
      if (!response.ok)
        throw new Error(
          "Export expired or access changed. Create a new export.",
        );
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download =
        operation.kind === "portability"
          ? `bump-portability-${operation.id}.bumpdb`
        : `bump-data-${operation.id}.${operation.kind==='csv'?'csv':'jsonl'}.gz`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Download failed.");
    } finally {
      setBusy(null);
    }
  }
  const visibleItems=items.filter(operation=>!onlyKinds||onlyKinds.includes(operation.kind));
  if(onlyKinds&&!visibleItems.length&&!error)return null;
  return (
    <section className="space-y-3">
      <h3 className="font-medium">Background operations</h3>
      <p className="text-xs text-fg-muted">
        Work continues after you leave this screen. Data exports expire after
        one hour. Interrupted recovery requires operator review before retrying.
      </p>
      {error && (
        <p role="alert" className="text-sm text-danger-text">
          {error}
        </p>
      )}
      <ul className="divide-y divide-line rounded-lg border border-line">
        {visibleItems.map((operation) => (
          <li
            key={operation.id}
            className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm"
          >
            <div>
              <p className="capitalize">
                {operation.kind} · {operation.status}
              </p>
              <p className="mt-1 text-xs text-fg-muted">
                {operation.phase} ·{" "}
                {new Date(operation.createdAt).toLocaleString()}
              </p>
              {operation.errorCode && (
                <p className="mt-1 text-xs text-danger-text">
                  {operation.errorCode}
                </p>
              )}
              {operation.result?.safetyBackupId && (
                <p className="mt-1 text-xs text-fg-muted">
                  Safety recovery point: {operation.result.safetyBackupId}
                </p>
              )}
            </div>
            {operation.downloadReady && (
              <Button
                variant="secondary"
                loading={busy === operation.id}
                disabled={busy !== null}
                onClick={() => void download(operation)}
              >
                {operation.kind==='portability'?'Download encrypted archive':'Download data'}
              </Button>
            )}
          </li>
        ))}
        {!items.length && (
          <li className="p-4 text-sm text-fg-muted">
            No background operations.
          </li>
        )}
      </ul>
    </section>
  );
}
