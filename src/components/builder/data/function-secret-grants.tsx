"use client";
import * as React from "react";
import { apiClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
type Grant = {
  name: string;
  version: string;
  revision: number;
  active: boolean;
  ready: boolean;
  secrets: { name: string; revision: number }[];
};
type Target = { name: string; id: string; hash: string };
export function FunctionSecretGrants({
  base,
  names,
  refreshKey,
}: {
  base: string;
  names: string[];
  refreshKey: string;
}) {
  const [data, setData] = React.useState<{
    grants: Grant[];
    targets: Target[];
  }>({ grants: [], targets: [] });
  const [target, setTarget] = React.useState("");
  const [selected, setSelected] = React.useState<string[]>([]);
  const [source, setSource] = React.useState("");
  const [confirmation, setConfirmation] = React.useState("");
  const [reviewed, setReviewed] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const alive = React.useRef(true);
  const load = React.useCallback(async () => {
    const value = await apiClient.get<typeof data>(`${base}/secret-grants`);
    if (alive.current) setData(value);
  }, [base]);
  React.useEffect(() => {
    alive.current = true;
    void load().catch((reason) => {
      if (alive.current)
        setError(
          reason instanceof Error
            ? reason.message
            : "Grants could not be loaded.",
        );
    });
    return () => {
      alive.current = false;
    };
  }, [load, refreshKey]);
  async function review(id: string) {
    setTarget(id);
    setSelected([]);
    setSource("");
    setConfirmation("");
    setReviewed(false);
    setError("");
    const version = data.targets.find((row) => row.id === id);
    if (!version) return;
    setBusy(true);
    try {
      const value = await apiClient.get<{ source: string }>(
        `${base}/functions/${version.name}/versions/${version.id}/source`,
      );
      if (alive.current) {
        setSource(value.source);
        setSelected(
          data.grants
            .find((row) => row.version === id)
            ?.secrets.map((row) => row.name)
            .filter((name) => names.includes(name)) || [],
        );
      }
    } catch (reason) {
      if (alive.current)
        setError(
          reason instanceof Error
            ? reason.message
            : "Source could not be loaded.",
        );
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function save(revoke?: Grant) {
    const version = revoke || data.targets.find((row) => row.id === target);
    if (!version || busy) return;
    const id = revoke ? revoke.version : target;
    if (!revoke && (!reviewed || confirmation !== id || !source)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiClient.post(`${base}/secret-grants`, {
        name: version.name,
        version: id,
        secrets: revoke ? [] : selected,
        expectedRevision:
          data.grants.find((row) => row.version === id)?.revision || 0,
        confirmation: id,
      });
      if (alive.current) {
        setOpen(false);
        setSource("");
        setNotice(
          revoke
            ? "Secret access revoked."
            : "Access saved for this immutable version. Replacing a secret requires a new review.",
        );
      }
      await load();
    } catch (reason) {
      if (alive.current)
        setError(
          reason instanceof Error
            ? reason.message
            : "Grant could not be saved.",
        );
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <section className="space-y-3 border-t border-line pt-5">
      <div className="flex items-center justify-between gap-3">
        <h4 className="font-semibold">Function access</h4>
        <Button
          disabled={busy || !data.targets.length || !names.length}
          onClick={() => {
            setTarget("");
            setSource("");
            setSelected([]);
            setError("");
            setOpen(true);
          }}
        >
          Grant access
        </Button>
      </div>
      <p className="text-sm text-fg-muted">
        Only the project owner can grant selected secrets to reviewed Function
        code. New versions receive no access. Functions have no external network
        access; logs are suppressed when secrets are available.
      </p>
      {error && (
        <p role="alert" className="text-sm text-danger-text">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {data.grants
        .filter((row) => row.active)
        .map((row) => (
          <div
            key={row.version}
            className="flex flex-wrap items-center justify-between gap-3 rounded border border-line p-3 text-sm"
          >
            <div>
              <p className="font-semibold">{row.name}</p>
              <p className="font-mono text-xs">{row.version}</p>
              {!row.ready && (
                <p className="text-danger-text">
                  A value changed or was removed. Review and grant access again.
                </p>
              )}
              <p className="text-fg-muted">
                {row.secrets
                  .map(
                    (secret) => `${secret.name} (revision ${secret.revision})`,
                  )
                  .join(", ")}
              </p>
            </div>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void save(row)}
            >
              Revoke access
            </Button>
          </div>
        ))}
      {!data.grants.some((row) => row.active) && (
        <p className="text-sm text-fg-muted">
          No Function has access to project secrets.
        </p>
      )}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) {
            setOpen(value);
            if (!value) setSource("");
          }
        }}
      >
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-auto">
          <DialogTitle>Review Function secret access</DialogTitle>
          <DialogDescription>
            Review the entire immutable source before trusting it with these
            values. Code can use or transform secrets; output checks cannot
            detect every transformation. Access is revoked by changing the grant
            or replacing a value.
          </DialogDescription>
          <label className="text-sm">
            Function version
            <select
              aria-label="Secret grant Function version"
              className="mt-1 w-full rounded border border-line bg-surface-1 p-2"
              value={target}
              disabled={busy}
              onChange={(event) => void review(event.target.value)}
            >
              <option value="">Choose a version</option>
              {data.targets.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name} — {row.id}
                </option>
              ))}
            </select>
          </label>
          {source && (
            <>
              <pre
                className="max-h-64 overflow-auto rounded border border-line p-3 text-xs"
                aria-label="Reviewed Function source"
              >
                {source}
              </pre>
              <fieldset className="space-y-2">
                <legend className="text-sm font-semibold">
                  Allowed secrets
                </legend>
                {names.map((name) => (
                  <label key={name} className="flex gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={selected.includes(name)}
                      onChange={(event) =>
                        setSelected((current) =>
                          event.target.checked
                            ? [...current, name]
                            : current.filter((value) => value !== name),
                        )
                      }
                    />
                    {name}
                  </label>
                ))}
              </fieldset>
              <label className="flex gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={reviewed}
                  onChange={(event) => setReviewed(event.target.checked)}
                />
                I reviewed this source and trust it with the selected values.
              </label>
              <label className="text-sm">
                Type the full version ID
                <Input
                  aria-label="Confirm secret grant version"
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                />
              </label>
            </>
          )}
          {error && (
            <p role="alert" className="text-sm text-danger-text">
              {error}
            </p>
          )}
          <Button
            loading={busy}
            disabled={
              !source ||
              !selected.length ||
              !reviewed ||
              confirmation !== target
            }
            onClick={() => void save()}
          >
            Save Function access
          </Button>
        </DialogContent>
      </Dialog>
    </section>
  );
}
