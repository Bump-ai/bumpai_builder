"use client";

import * as React from "react";
import { ChevronDown, ChevronUp, FilePlus2, Pencil, Trash2 } from "lucide-react";
import type { ChatMessage } from "@/types";

export function EditsBubble({ message, onOpenFile }: { message: ChatMessage; onOpenFile?: (path: string) => void }) {
  const [expanded, setExpanded] = React.useState(false);
  const [limit, setLimit] = React.useState(6);

  React.useEffect(() => {
    const update = () => setLimit(window.innerWidth < 768 ? 4 : window.innerWidth < 1024 ? 5 : 6);
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  const edits = message.edits ?? [];
  if (edits.length === 0) return null;
  const hidden = Math.max(0, edits.length - limit);
  const visible = expanded ? edits : edits.slice(0, limit);

  return (
    <div className="flex w-full justify-start">
      <div className="w-full max-w-[92%] overflow-hidden rounded-xl border border-brand/20 bg-brand/5 shadow-card">
        <button
          type="button"
          disabled={hidden === 0}
          onClick={() => setExpanded((value) => !value)}
          className="flex w-full items-center justify-between gap-3 border-b border-brand/15 bg-brand/5 px-3.5 py-2.5 text-left disabled:cursor-default"
        >
          <span className="flex items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-brand-text">Files modified</span>
            <span className="rounded-full bg-brand/10 px-2 py-0.5 text-[10px] font-bold text-brand-text">{edits.length}</span>
          </span>
          {hidden > 0 && (
            <span className="flex items-center gap-1 text-xs font-medium text-brand-text">
              {expanded ? "Show less" : `${hidden} more`}
              {expanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
            </span>
          )}
        </button>

        <div className="flex flex-col gap-0.5 p-1.5">
          {visible.map((edit, index) => {
            const Icon = edit.action === "create" ? FilePlus2 : edit.action === "delete" ? Trash2 : Pencil;
            const label = <>
              <Icon className="size-3.5 shrink-0 text-fg-subtle" />
              <code className="min-w-0 flex-1 truncate rounded border border-line bg-surface-1 px-2 py-1 text-[11px] text-fg">{edit.path}</code>
            </>;
            return onOpenFile ? (
              <button key={edit.path} type="button" onClick={() => onOpenFile(edit.path)}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-surface-1/70">
                {label}
              </button>
            ) : (
              <div
                key={edit.path}
                className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors hover:bg-surface-1/70"
                style={index === 0 ? { animation: "fade-in .25s ease-out" } : undefined}
              >
                {label}
              </div>
            );
          })}
        </div>

        {hidden > 0 && !expanded && (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="w-full border-t border-line px-3 py-2 text-center text-xs font-medium text-fg-muted transition-colors hover:bg-surface-1/60 hover:text-fg"
          >
            View {hidden} more
          </button>
        )}
      </div>
    </div>
  );
}

