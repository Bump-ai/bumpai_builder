"use client";

import * as React from "react";
import { apiClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

type RecoveryState = {
  inProgress: boolean;
  canReconcile: boolean;
  backupId: string | null;
  safetyBackupId: string | null;
  leaseUntil: string | null;
};

export function DatabaseRecovery({
  base,
  revision,
  onChanged,
}: {
  base: string;
  revision: number;
  onChanged: () => void;
}) {
  const [state, setState] = React.useState<RecoveryState | null>(null);
  const [confirm, setConfirm] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");

  React.useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const value = await apiClient.get<RecoveryState>(`${base}/recovery`);
        if (!live) return;
        setState(value);
        setError("");
        if (value.inProgress) timer = setTimeout(() => void refresh(), 10_000);
      } catch (reason) {
        if (!live) return;
        setState(null);
        setError(
          reason instanceof Error
            ? reason.message
            : "Recovery state could not be loaded.",
        );
      }
    }
    void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [base, revision]);

  if (!state?.inProgress && !error && !notice) return null;
  return (
    <section
      className="space-y-3 rounded-lg border border-danger p-4"
      aria-label="Backend recovery state"
    >
      <h3 className="font-medium">Backend recovery needs attention</h3>
      {state?.inProgress && (
        <>
          <p className="text-sm text-fg-muted">
            Saved data and sign-in are fenced while recovery is checked.{" "}
            {state.canReconcile
              ? "The worker deadline has passed. Review the recovery points, then reconcile the committed state. This will not replay the restore."
              : "A recovery worker is active. Its lease ends at " +
                (state.leaseUntil
                  ? new Date(state.leaseUntil).toLocaleString()
                  : "the recorded deadline") +
                "."}
          </p>
          <dl className="space-y-1 text-xs text-fg-muted">
            <div>
              <dt className="inline">Requested recovery point: </dt>
              <dd className="inline">{state.backupId || "Unavailable"}</dd>
            </div>
            <div>
              <dt className="inline">Safety recovery point: </dt>
              <dd className="inline">
                {state.safetyBackupId || "Not yet created"}
              </dd>
            </div>
          </dl>
          {state.canReconcile && (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => setConfirm(true)}
            >
              Review interrupted recovery
            </Button>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger-text">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-fg-muted">
          {notice}
        </p>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={(open) => {
          if (!busy) setConfirm(open);
        }}
        title="Reconcile interrupted recovery?"
        description="The server will inspect the PostgreSQL commit marker and verify the current schema. It will not reapply the backup. Sessions must sign in again. If verification fails, access stays fenced for operator review."
        confirmText="Inspect and reconcile"
        loading={busy}
        onConfirm={async () => {
          setBusy(true);
          setError("");
          try {
            const result = await apiClient.post<{
              replacementCommitted: boolean;
            }>(`${base}/recovery/reconcile`, { confirmed: true });
            setConfirm(false);
            setState(null);
            onChanged();
            setNotice(
              result.replacementCommitted
                ? "Recovery replacement committed and verified. App sessions must sign in again."
                : "Recovery replacement did not commit. The previous data was verified; app sessions must sign in again.",
            );
          } catch (reason) {
            setError(
              reason instanceof Error
                ? reason.message
                : "Recovery reconciliation failed.",
            );
          } finally {
            setBusy(false);
          }
        }}
      />
    </section>
  );
}
