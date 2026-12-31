"use client";

import * as React from "react";
import { apiClient } from "@/lib/api/client";
import { isNewProjectSecretName } from "@/lib/builder/secret-request";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FunctionSecretGrants } from "./function-secret-grants";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

type Secret = {
  name: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
};
type Draft = { name: string; value: string };
const blank = (): Draft => ({ name: "", value: "" });
const validName = isNewProjectSecretName;

export function ProjectSecrets({
  base,
  canManage,
  headingLevel = 3,
  managedStripe = [],
  onOpenPayments,
}: {
  base: string;
  canManage: boolean;
  headingLevel?: 2 | 3;
  managedStripe?: { name: string; mode: "test" | "live"; createdAt?: string }[];
  onOpenPayments?: () => void;
}) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const [items, setItems] = React.useState<Secret[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [adding, setAdding] = React.useState(false);
  const [drafts, setDrafts] = React.useState<Draft[]>([blank()]);
  const [replacing, setReplacing] = React.useState<Secret | null>(null);
  const [replacement, setReplacement] = React.useState("");
  const [removing, setRemoving] = React.useState<Secret | null>(null);
  const [confirmation, setConfirmation] = React.useState("");
  const active = React.useRef(true);

  const refresh = React.useCallback(async () => {
    const result = await apiClient.get<{ secrets: Secret[] }>(
      `${base}/secrets`,
    );
    if (active.current) setItems(result.secrets);
  }, [base]);
  React.useEffect(() => {
    active.current = true;
    if (!canManage) {
      setItems([]);
      setLoading(false);
      return () => {
        active.current = false;
      };
    }
    setLoading(true);
    void refresh()
      .catch((reason) => {
        if (active.current)
          setError(
            reason instanceof Error
              ? reason.message
              : "Secrets could not be loaded.",
          );
      })
      .finally(() => {
        if (active.current) setLoading(false);
      });
    return () => {
      active.current = false;
      setItems([]);
      setDrafts([blank()]);
      setReplacement("");
    };
  }, [base, canManage, refresh]);

  async function saveNew() {
    if (busy || !canManage) return;
    setError("");
    setNotice("");
    const names = drafts.map((row) => row.name.trim());
    if (
      drafts.length > 20 ||
      names.some(
        (name, index) =>
          !validName(name) ||
          !drafts[index].value ||
          new TextEncoder().encode(drafts[index].value).length > 4096 ||
          /[\0\r\n]/.test(drafts[index].value),
      ) ||
      new Set(names).size !== names.length
    ) {
      setError(
        "Use distinct uppercase private names without a VITE_ prefix, and values of 1–4096 bytes without line breaks.",
      );
      return;
    }
    setBusy(true);
    let saved = 0;
    try {
      for (const draft of drafts) {
        await apiClient.post(`${base}/secrets`, {
          name: draft.name.trim(),
          value: draft.value,
          expectedRevision: 0,
        });
        saved++;
        if (active.current) setDrafts((current) => current.slice(1));
      }
      if (active.current) {
        setAdding(false);
        setDrafts([blank()]);
        setNotice(
          `${saved} secret${saved === 1 ? "" : "s"} saved. Values will not be shown again.`,
        );
      }
    } catch (reason) {
      if (active.current)
        setError(
          `${saved ? `${saved} saved. ` : ""}${reason instanceof Error ? reason.message : "Secret save failed."}`,
        );
    } finally {
      await refresh().catch(() => {});
      if (active.current) setBusy(false);
    }
  }
  async function saveReplacement() {
    if (!replacing || busy || !canManage) return;
    setBusy(true);
    setError("");
    try {
      await apiClient.post(`${base}/secrets`, {
        name: replacing.name,
        value: replacement,
        expectedRevision: replacing.revision,
      });
      if (active.current) {
        setReplacing(null);
        setReplacement("");
        setNotice(
          `${replacing.name} replaced. The previous value cannot be recovered from this screen.`,
        );
      }
      await refresh();
    } catch (reason) {
      if (active.current)
        setError(
          reason instanceof Error
            ? reason.message
            : "Secret replacement failed.",
        );
    } finally {
      if (active.current) setBusy(false);
    }
  }
  async function deleteSecret() {
    if (!removing || busy || confirmation !== removing.name || !canManage)
      return;
    setBusy(true);
    setError("");
    try {
      await apiClient.post(
        `${base}/secrets/${encodeURIComponent(removing.name)}/delete`,
        { expectedRevision: removing.revision, confirmation },
      );
      if (active.current) {
        setNotice(`${removing.name} deleted.`);
        setRemoving(null);
        setConfirmation("");
      }
      await refresh();
    } catch (reason) {
      if (active.current)
        setError(
          reason instanceof Error ? reason.message : "Secret deletion failed.",
        );
    } finally {
      if (active.current) setBusy(false);
    }
  }

  if (!canManage)
    return (
      <p className="rounded border border-line p-5 text-sm text-fg-muted">
        Only the project owner can manage secrets.
      </p>
    );
  return (
    <section className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Heading className="text-lg font-semibold">Secrets</Heading>
          <p className="mt-1 text-sm text-fg-muted">
            Securely store project values such as API keys. Values are
            write-only.
          </p>
        </div>
        <Button
          disabled={busy || loading || items.length >= 20}
          onClick={() => {
            setError("");
            setDrafts([blank()]);
            setAdding(true);
          }}
        >
          Add secret
        </Button>
      </header>
      <p className="rounded border border-line p-3 text-xs text-fg-muted">
        Stored secrets are encrypted and visible only as names here. Runtime
        access requires an owner-approved grant to a reviewed Function version.
        Replacing a secret requires reviewing its grants again.
        {managedStripe.length > 0 && " Stripe-managed keys are used by the Payments connector."}
      </p>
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
      <div className="overflow-hidden rounded-lg border border-line">
        <table className="w-full text-left text-sm">
          <thead className="bg-surface-2">
            <tr>
              <th className="px-4 py-3">Name</th>
              <th className="px-4 py-3">Created</th>
              <th className="px-4 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {managedStripe.map(item => <tr key={`stripe-${item.mode}`} className="border-t border-line">
              <td className="px-4 py-3"><span className="font-mono">{item.name}</span><span className="ml-2 rounded bg-surface-3 px-1.5 py-0.5 text-xs text-fg-muted">Stripe-managed · {item.mode}</span></td>
              <td className="px-4 py-3 text-fg-muted">{item.createdAt ? new Date(item.createdAt).toLocaleDateString() : "—"}</td>
              <td className="px-4 py-3">{onOpenPayments && <Button size="sm" variant="ghost" onClick={onOpenPayments}>Manage in Payments</Button>}</td>
            </tr>)}
            {items.map((item) => (
              <tr key={item.name} className="border-t border-line">
                <td className="px-4 py-3 font-mono">{item.name}</td>
                <td className="px-4 py-3 text-fg-muted">
                  {new Date(item.createdAt).toLocaleDateString()}
                </td>
                <td className="px-4 py-3">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Actions for ${item.name}`}
                      >
                        ⋯
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <DropdownMenuItem
                        onSelect={() => {
                          setError("");
                          setReplacement("");
                          setReplacing(item);
                        }}
                      >
                        Replace
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => {
                          setError("");
                          setConfirmation("");
                          setRemoving(item);
                        }}
                      >
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && items.length === 0 && managedStripe.length === 0 && (
          <p className="p-5 text-sm text-fg-muted">No project secrets yet.</p>
        )}
        {loading && (
          <p role="status" className="p-5 text-sm text-fg-muted">
            Loading secrets…
          </p>
        )}
      </div>
      <Dialog
        open={adding}
        onOpenChange={(open) => {
          if (!busy) {
            setAdding(open);
            if (!open) setDrafts([blank()]);
          }
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-auto">
          <DialogTitle>Add new secret</DialogTitle>
          <DialogDescription>
            Save up to 20 distinct names. Values are encrypted and cannot be
            viewed again.
          </DialogDescription>
          {error && (
            <p role="alert" className="text-sm text-danger-text">
              {error}
            </p>
          )}
          <div className="space-y-3">
            {drafts.map((draft, index) => (
              <div
                key={index}
                className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]"
              >
                <label className="text-xs">
                  Name
                  <Input
                    aria-label={`Secret name ${index + 1}`}
                    autoComplete="off"
                    value={draft.name}
                    placeholder="SECRET_NAME"
                    onChange={(event) =>
                      setDrafts((current) =>
                        current.map((row, i) =>
                          i === index
                            ? { ...row, name: event.target.value.toUpperCase() }
                            : row,
                        ),
                      )
                    }
                  />
                </label>
                <label className="text-xs">
                  Value
                  <Input
                    aria-label={`Secret value ${index + 1}`}
                    type="password"
                    autoComplete="new-password"
                    value={draft.value}
                    placeholder="Secret value"
                    onChange={(event) =>
                      setDrafts((current) =>
                        current.map((row, i) =>
                          i === index
                            ? { ...row, value: event.target.value }
                            : row,
                        ),
                      )
                    }
                  />
                </label>
                <Button
                  variant="ghost"
                  aria-label={`Remove secret row ${index + 1}`}
                  disabled={busy || drafts.length === 1}
                  onClick={() =>
                    setDrafts((current) =>
                      current.filter((_, i) => i !== index),
                    )
                  }
                >
                  ×
                </Button>
              </div>
            ))}
          </div>
          <div className="flex justify-between gap-2">
            <Button
              variant="secondary"
              disabled={busy || drafts.length + items.length >= 20}
              onClick={() => {
                if (drafts.every((row) => validName(row.name) && row.value))
                  setDrafts((current) => [...current, blank()]);
                else
                  setError(
                    "Complete the current secret before adding another.",
                  );
              }}
            >
              Add another
            </Button>
            <Button
              loading={busy}
              disabled={
                !drafts.every((row) => validName(row.name) && row.value)
              }
              onClick={() => void saveNew()}
            >
              Save
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(replacing)}
        onOpenChange={(open) => {
          if (!busy && !open) {
            setReplacing(null);
            setReplacement("");
          }
        }}
      >
        <DialogContent>
          <DialogTitle>Replace {replacing?.name}</DialogTitle>
          <DialogDescription>
            The old value cannot be viewed. A new value replaces it after
            saving.
          </DialogDescription>
          {error && (
            <p role="alert" className="text-sm text-danger-text">
              {error}
            </p>
          )}
          <Input
            aria-label="New secret value"
            type="password"
            autoComplete="new-password"
            value={replacement}
            onChange={(event) => setReplacement(event.target.value)}
          />
          <Button
            disabled={!replacement}
            loading={busy}
            onClick={() => void saveReplacement()}
          >
            Replace secret
          </Button>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(open) => {
          if (!busy && !open) {
            setRemoving(null);
            setConfirmation("");
          }
        }}
        title={`Delete ${removing?.name || "secret"}?`}
        description="This removes the stored value. Any future runtime grant would need a new value. Type the exact name to confirm."
        confirmText="Delete secret"
        loading={busy}
        onConfirm={() => void deleteSecret()}
      >
        <label className="block space-y-2 text-sm">
          Type {removing?.name}
          <Input
            aria-label="Confirm secret name"
            autoComplete="off"
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
          />
        </label>
      </ConfirmDialog>
      <FunctionSecretGrants
        base={base}
        names={items.map((item) => item.name)}
        refreshKey={items
          .map((item) => `${item.name}:${item.revision}`)
          .join(",")}
      />
    </section>
  );
}
