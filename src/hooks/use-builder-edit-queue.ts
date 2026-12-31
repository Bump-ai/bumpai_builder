"use client";

import * as React from "react";
import type { SendBuilderMessageInput } from "@/types";
import type { PreviewTextDraft } from "@/lib/builder/preview-interactions";
import { ApiError } from "@/lib/api/client";

type Edit = { kind: "chat"; input: SendBuilderMessageInput } |
  { kind: "text"; drafts: PreviewTextDraft[]; route: string };
export type QueuedBuilderEdit = Edit & { id: string; status: "waiting" | "running" | "failed"; error?: string; retries: number };

export function useBuilderEditQueue({
  paused, canSend, canSave, run,
}: {
  paused: boolean; canSend: boolean; canSave: boolean;
  run: (edit: QueuedBuilderEdit) => Promise<void | { drafts: PreviewTextDraft[]; error: string }>;
}) {
  const [edits, setEdits] = React.useState<QueuedBuilderEdit[]>([]);
  const running = React.useRef(false);
  const [retryAt, setRetryAt] = React.useState(0);
  const head = edits.find(edit => edit.status === "waiting");
  const ready = !paused && (head?.kind === "text" ? canSave : canSend);
  const execute = React.useEffectEvent(async (edit: QueuedBuilderEdit) => {
    running.current = true;
    setEdits(items => items.map(item => item.id === edit.id ? { ...item, status: "running" } : item));
    try {
      const remaining = await run(edit);
      setEdits(items => remaining ? items.map(item => item.id === edit.id && item.kind === "text"
        ? { ...item, drafts: remaining.drafts, error: remaining.error, status: "failed" } : item) :
        items.filter(item => item.id !== edit.id));
    } catch (error) {
      // The runner can briefly hold its save lock after Builder reports idle.
      const busy = error instanceof ApiError && error.status === 409 &&
        /wait for the (agent|current edit)|live preview is saving/i.test(error.message);
      if (busy && edit.retries < 4) setRetryAt(Date.now() + 1250);
      setEdits(items => items.map(item => item.id !== edit.id ? item : busy && edit.retries < 4
        ? { ...item, status: "waiting", retries: item.retries + 1 }
        : { ...item, status: "failed", error: error instanceof Error ? error.message : "Couldn't apply this edit." }));
    } finally { running.current = false; }
  });
  React.useEffect(() => {
    if (!head || !ready || running.current) return;
    const timer = window.setTimeout(() => void execute(head), Math.max(0, retryAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [head, ready, retryAt]);
  const add = (edit: Edit) => {
    if (edits.length >= 10) return false;
    setEdits(items => [...items, { ...edit, id: crypto.randomUUID(), status: "waiting", retries: 0 }]);
    return true;
  };
  const remove = (id: string) => setEdits(items => items.filter(item => item.id !== id || item.status === "running"));
  const retry = (id: string) => setEdits(items => items.map(item => item.id === id && item.status === "failed"
    ? { ...item, status: "waiting", error: undefined, retries: 0 } : item));
  return { edits, add, remove, retry };
}
