"use client";
import * as React from "react";
import { apiClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
export function DatabaseRemoval({
  base,
  onChanged,
}: {
  base: string;
  onChanged: () => void;
}) {
  const [review, setReview] = React.useState<{
      token: string;
      projectName: string;
      tables: number;
      instructions: string;
    } | null>(null),
    [confirmation, setConfirmation] = React.useState(""),
    [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState("");
  const context = React.useRef(base);
  context.current = base;
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    const target = base;
    try {
      await action();
    } catch (reason) {
      if (context.current === target)
        setError(
          reason instanceof Error ? reason.message : "The action failed.",
        );
    } finally {
      if (context.current === target) setBusy(false);
    }
  }
  React.useEffect(() => {
    context.current = base;
    return () => {
      context.current = "";
    };
  }, [base]);
  return (
    <section className="space-y-3 rounded-lg border border-danger p-4">
      <h3 className="font-medium">Remove database</h3>
      <p className="text-sm text-fg-muted">
        Stops saved-data access, sign-in, Functions and Jobs. A final recovery
        point is required. Contents remain in private quarantine for seven days
        before permanent cleanup; project source is preserved.
      </p>
      {error && (
        <p role="alert" className="text-sm text-danger-text">
          {error}
        </p>
      )}
      <Button
        variant="destructive"
        disabled={busy}
        loading={busy}
        onClick={() =>
          void run(async () => {
            const value = await apiClient.post<NonNullable<typeof review>>(
              `${base}/removal/review`,
            );
            if (context.current === base) {
              setConfirmation("");
              setReview(value);
            }
          })
        }
      >
        Review removal
      </Button>
      <ConfirmDialog
        open={Boolean(review)}
        onOpenChange={(open) => !busy && !open && setReview(null)}
        title="Remove this project database?"
        description={
          review
            ? `${review.instructions} This project has ${review.tables} managed tables/views.`
            : ""
        }
        confirmText="Remove database"
        loading={busy}
        onConfirm={() =>
          void run(async () => {
            if (confirmation !== review?.projectName)
              throw new Error("Type the exact project name.");
            await apiClient.post(`${base}/removal`, {
              reviewToken: review.token,
              confirmation,
            });
            if (context.current === base) {
              setReview(null);
              onChanged();
            }
          })
        }
      >
        <label className="space-y-2 text-sm">
          <span>Type {review?.projectName} to confirm</span>
          <Input
            autoComplete="off"
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            disabled={busy}
          />
        </label>
      </ConfirmDialog>
    </section>
  );
}
export function RemovedDatabase({
  base,
  recoverUntil,
  purgedAt,
  onChanged,
  canManage,
}: {
  base: string;
  recoverUntil?: string;
  purgedAt?: string;
  onChanged: () => void;
  canManage: boolean;
}) {
  const [confirm, setConfirm] = React.useState(false),
    [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState("");
  const available =
    !purgedAt && recoverUntil && new Date(recoverUntil) > new Date();
  return (
    <section className="space-y-4 rounded-lg border border-line p-6">
      <h3 className="font-semibold">Database access removed</h3>
      <p className="text-sm text-fg-muted">
        App data and sign-in are unavailable. Source and static hosting remain
        available.{" "}
        {available
          ? `Private recovery is available until ${new Date(recoverUntil!).toLocaleString()}.`
          : "The recovery window has ended. Contact an operator if you need a new backend; old Mongo snapshots will not be reused."}
      </p>
      {error && (
        <p role="alert" className="text-sm text-danger-text">
          {error}
        </p>
      )}
      {available && canManage && (
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => setConfirm(true)}
        >
          Recover quarantine
        </Button>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={(open) => !busy && setConfirm(open)}
        title="Recover this database?"
        description="This keeps the backend paused and sessions revoked. Review data, resume the backend, and deliberately re-enable any compatible Functions and Jobs."
        loading={busy}
        confirmText="Recover backend"
        onConfirm={async () => {
          setBusy(true);
          setError("");
          try {
            await apiClient.post(`${base}/removal/undo`, { confirmed: true });
            setConfirm(false);
            onChanged();
          } catch (reason) {
            setError(
              reason instanceof Error ? reason.message : "Recovery failed.",
            );
          } finally {
            setBusy(false);
          }
        }}
      />
    </section>
  );
}
