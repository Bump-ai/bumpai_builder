"use client";

import * as React from "react";
import { Braces, ChevronDown, ChevronUp, Copy, Trash2, X } from "lucide-react";
import type {
  BuilderConnectionStatus,
  BuilderEventLogEntry,
  BuilderPodStatus,
  BuilderPreviewMode,
} from "@/types";
import { cn } from "@/lib/utils";

export function BuilderEventInspector({
  events,
  connectionStatus,
  generationPhase,
  hasSuccessfulBuild,
  projectStatus,
  podStatus,
  previewMode,
}: {
  events: BuilderEventLogEntry[];
  connectionStatus?: BuilderConnectionStatus;
  generationPhase?: string;
  hasSuccessfulBuild?: boolean;
  projectStatus?: string;
  podStatus?: BuilderPodStatus;
  previewMode?: BuilderPreviewMode;
}) {
  const [open, setOpen] = React.useState(false);
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const [filter, setFilter] = React.useState("");
  const [hiddenBefore, setHiddenBefore] = React.useState(0);

  const visible = events
    .slice(hiddenBefore)
    .filter((event) => !filter || event.type.toLowerCase().includes(filter.toLowerCase()));

  const copyEvents = () => {
    void navigator.clipboard.writeText(JSON.stringify(visible, null, 2));
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="fixed bottom-4 right-4 z-[70] flex h-10 items-center gap-2 rounded-full border border-line bg-surface-1 px-4 text-xs font-semibold text-fg shadow-elevated transition-colors hover:bg-surface-2"
      >
        <Braces className="size-4 text-brand-text" />
        Events
        <span className="rounded-full bg-surface-3 px-1.5 py-0.5 text-[10px] text-fg-muted">{events.length}</span>
      </button>
    );
  }

  return (
    <aside className="fixed bottom-4 right-4 top-20 z-[70] flex w-[min(560px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-line bg-surface-1 shadow-elevated">
      <div className="flex items-center justify-between border-b border-line px-3 py-2.5">
        <div className="flex items-center gap-2">
          <Braces className="size-4 text-brand-text" />
          <span className="text-sm font-semibold text-fg">Builder events</span>
        </div>
        <div className="flex items-center gap-1">
          <button type="button" onClick={copyEvents} aria-label="Copy events" className="grid size-8 place-items-center rounded-md text-fg-subtle hover:bg-surface-2 hover:text-fg">
            <Copy className="size-3.5" />
          </button>
          <button type="button" onClick={() => setHiddenBefore(events.length)} aria-label="Clear events" className="grid size-8 place-items-center rounded-md text-fg-subtle hover:bg-surface-2 hover:text-danger-text">
            <Trash2 className="size-3.5" />
          </button>
          <button type="button" onClick={() => setOpen(false)} aria-label="Close event inspector" className="grid size-8 place-items-center rounded-md text-fg-subtle hover:bg-surface-2 hover:text-fg">
            <X className="size-4" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-px border-b border-line bg-line sm:grid-cols-6">
        <Status label="Connection" value={connectionStatus || "disconnected"} />
        <Status label="Project" value={projectStatus || "creating"} />
        <Status label="Pod" value={podStatus || "stopped"} />
        <Status label="Agent" value={generationPhase || "idle"} />
        <Status label="Preview" value={previewMode || "none"} />
        <Status label="Built" value={hasSuccessfulBuild ? "yes" : "no"} />
      </div>

      <div className="border-b border-line p-2">
        <input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filter event names…"
          className="h-9 w-full rounded-md border border-line bg-field px-3 text-xs text-fg outline-none focus:border-brand"
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto bg-surface-2/40 p-2">
        {visible.length === 0 ? (
          <p className="py-12 text-center text-xs text-fg-subtle">No matching events.</p>
        ) : (
          <ol className="flex flex-col gap-1.5">
            {visible.map((event) => {
              const isExpanded = expanded === event.id;
              return (
                <li key={event.id} className="overflow-hidden rounded-lg border border-line bg-surface-1">
                  <button
                    type="button"
                    onClick={() => setExpanded(isExpanded ? null : event.id)}
                    className="flex w-full items-center gap-2 px-2.5 py-2 text-left"
                  >
                    <span
                      className={cn(
                        "w-5 text-center font-mono text-xs font-bold",
                        event.direction === "server" ? "text-success-text" : "text-brand-text",
                      )}
                    >
                      {event.direction === "server" ? "←" : "→"}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs font-semibold text-fg">
                      {event.type}
                    </span>
                    {event.sequence !== undefined && (
                      <span className="font-mono text-[10px] text-fg-subtle">#{event.sequence}</span>
                    )}
                    <span className="text-[10px] text-fg-subtle">
                      {new Date(event.timestamp).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" })}
                    </span>
                    {isExpanded ? <ChevronUp className="size-3.5 text-fg-subtle" /> : <ChevronDown className="size-3.5 text-fg-subtle" />}
                  </button>
                  {isExpanded && (
                    <pre className="max-h-64 overflow-auto border-t border-line bg-[#0d1117] p-3 text-[10px] leading-relaxed text-[#c9d1d9]">
                      {JSON.stringify(event.payload, null, 2)}
                    </pre>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </aside>
  );
}

function Status({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col bg-surface-1 px-3 py-2">
      <span className="text-[9px] font-semibold uppercase tracking-wide text-fg-subtle">{label}</span>
      <span className="truncate text-xs font-medium capitalize text-fg">{value}</span>
    </div>
  );
}
