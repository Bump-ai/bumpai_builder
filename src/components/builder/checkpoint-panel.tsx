"use client";

import * as React from "react";
import { History, RotateCcw, Trash2, X } from "lucide-react";
import type { Checkpoint } from "@/types";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { getCheckpoints, deleteCheckpoint, restoreCheckpoint } from "@/lib/api/builder";
import { relativeTime } from "@/lib/format";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

/**
 * Version history + checkpoint restore (client_requirements §5.9 — the one new
 * feature, treated as a showcase). Each entry shows a date and a descriptive
 * title with an unmistakable Restore action. Restore enters a pending state,
 * closes the panel on completion, and confirms via toast (§30) — success is
 * never reported before the action resolves (§32 Phase 6 exit).
 */
export function CheckpointPanel({
  projectId,
  codeHistoryRevision,
  onClose,
  onRestored,
  canEdit = true,
}: {
  projectId: string;
  codeHistoryRevision?: string;
  onClose: () => void;
  onRestored?: () => void;
  canEdit?: boolean;
}) {
  const [checkpoints, setCheckpoints] = React.useState<Checkpoint[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [restoringId, setRestoringId] = React.useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = React.useState<Checkpoint | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<Checkpoint | null>(null);
  const loadVersion = React.useRef(0);

  const load = React.useCallback(() => {
    const version = ++loadVersion.current;
    setLoading(true);
    void getCheckpoints(projectId).then((c) => {
      if (version !== loadVersion.current) return;
      setCheckpoints(c);
      setLoading(false);
    });
  }, [projectId]);

  React.useEffect(() => load(), [load, codeHistoryRevision]);

  const restore = async (cp: Checkpoint) => {
    if (!canEdit) return;
    setRestoringId(cp.id);
    try {
      await restoreCheckpoint(projectId, cp.id);
      toast({ title: "Checkpoint restored", description: cp.title, variant: "success" });
      onRestored?.();
      onClose();
    } catch (error) {
      toast({
        title: "Couldn't restore the checkpoint",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setRestoringId(null);
      setRestoreTarget(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || !canEdit) return;
    try {
      await deleteCheckpoint(projectId, deleteTarget.id);
      setDeleteTarget(null);
      load();
    } catch (error) {
      toast({ title: "Couldn't delete the checkpoint", description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' });
    }
  };

  return (
    <div className="flex size-full flex-col bg-surface-1">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <span className="flex items-center gap-2 text-sm font-semibold text-fg">
          <History className="size-4 text-fg-subtle" />
          History
        </span>
        <button
          type="button"
          aria-label="Close history"
          onClick={onClose}
          className="grid size-8 place-items-center rounded-md text-fg-subtle transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <p className="mb-3 px-1 text-xs leading-relaxed text-fg-muted">Checkpoints save your code, including unfinished changes. Restoring changes your draft code and keeps your chat, database, newer checkpoints, and published site as they are.</p>
        {loading ? (
          <p className="px-2 py-8 text-center text-sm text-fg-subtle">Loading history…</p>
        ) : checkpoints.length === 0 ? (
          <EmptyState
            icon={<History />}
            title="No checkpoints found yet"
            description="Checkpoints are saved as you build, so you can restore an earlier version at any time."
          />
        ) : (
          <ol className="flex flex-col">
            {checkpoints.map((cp, i) => {
              const isRestoring = restoringId === cp.id;
              return (
                <li key={cp.id} className="relative flex gap-3 pb-4 last:pb-0">
                  {/* Timeline rail */}
                  <div className="flex flex-col items-center">
                    <span className="mt-1.5 size-2 shrink-0 rounded-full bg-brand" aria-hidden />
                    {i < checkpoints.length - 1 && <span className="w-px flex-1 bg-line" aria-hidden />}
                  </div>
                  <div className={cn("flex flex-1 flex-col gap-2 rounded-lg border border-line bg-surface-1 p-3 shadow-card", isRestoring && "opacity-70")}>
                    <div className="flex flex-col gap-0.5">
                      <time dateTime={cp.createdAt} title={new Date(cp.createdAt).toLocaleString()} className="text-xs text-fg-subtle">{relativeTime(cp.createdAt)}</time>
                      <span className="break-words text-sm font-medium text-fg">{cp.title}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setRestoreTarget(cp)}
                        loading={isRestoring}
                        disabled={restoringId !== null || !canEdit}
                        className="flex-1"
                      >
                        {!isRestoring && <RotateCcw />}
                        {isRestoring ? "Restoring…" : "Restore checkpoint"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Delete checkpoint"
                        onClick={() => setDeleteTarget(cp)}
                        disabled={restoringId !== null || !canEdit}
                        className="text-fg-subtle hover:text-danger-text"
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <ConfirmDialog
        open={restoreTarget !== null}
        onOpenChange={(open) => { if (!open && !restoringId) setRestoreTarget(null); }}
        title="Restore this checkpoint?"
        description={restoreTarget && <>Your draft code will return to the version saved on {new Date(restoreTarget.createdAt).toLocaleString()}. Your chat and newer checkpoints will still be available.</>}
        confirmText="Restore"
        variant="default"
        loading={restoringId !== null}
        onConfirm={() => { if (restoreTarget) return restore(restoreTarget); }}
      />
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(v) => !v && setDeleteTarget(null)}
        title="Delete this checkpoint?"
        description="This removes the saved version. It can't be undone."
        confirmText="Delete"
        icon="trash"
        onConfirm={confirmDelete}
      />
    </div>
  );
}
