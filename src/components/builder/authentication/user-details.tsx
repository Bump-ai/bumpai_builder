"use client";
import * as React from "react";
import { apiClient,ApiError } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
type Detail = {
  id: string;
  email: string;
  name: string;
  createdAt: string;
  updatedAt: string | null;
  lastSignInAt: string | null;
  invitedAt: string | null;
  confirmationSentAt: string | null;
  confirmedAt: string | null;
  suspendedAt: string | null;
  isAnonymous: boolean;
  guestExpiresAt: string | null;
  activeSessions: number;
  providers: Array<{ method: string; enabled: boolean; linked: boolean }>;
};
export function UserDetails({
  base,
  userId,
  onClose,
  onChanged,
}: {
  base: string;
  userId: string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [user, setUser] = React.useState<Detail | null>(null),
    [raw, setRaw] = React.useState(false),
    [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState(""),
    [notice, setNotice] = React.useState(""),
    [revision, setRevision] = React.useState(0);
  React.useEffect(() => {
    setUser(null);
    setRaw(false);
    setNotice("");
    setError("");
  }, [base, userId]);
  React.useEffect(() => {
    if (!userId) return;
    let live = true;
    void apiClient
      .get<{ user: Detail }>(`${base}/${userId}`)
      .then((value) => {
        if (live) setUser(value.user);
      })
      .catch((reason) => {
        if (live) {setUser(null);setError(reason.message);}
      });
    return () => {
      live = false;
    };
  }, [base, userId, revision]);
  const stamp = (value: string | null) =>
    value ? new Date(value).toLocaleString() : "Not recorded";
  const values = user
    ? [
        ["Email", user.email || "Anonymous"],
        ["User ID", user.id],
        ["Created", stamp(user.createdAt)],
        ["Updated", stamp(user.updatedAt)],
        ["Invited", stamp(user.invitedAt)],
        ["Confirmation sent", stamp(user.confirmationSentAt)],
        ["Confirmed", stamp(user.confirmedAt)],
        ["Last signed in", stamp(user.lastSignInAt)],
        ["Access", user.suspendedAt ? "Suspended" : "Active"],
        ["Anonymous", user.isAnonymous ? "Yes" : "No"],
        ...(user.isAnonymous
          ? [["Guest inactivity expiry", stamp(user.guestExpiresAt)]]
          : []),
        ["Active sessions", String(user.activeSessions)],
      ]
    : [];
  return (
    <Dialog
      open={Boolean(userId)}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-auto">
        <DialogTitle>{user?.name || user?.email || "App user"}</DialogTitle>
        <DialogDescription>
          Project-scoped account details. Credentials, tokens and private
          provider identifiers are excluded.
        </DialogDescription>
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
        {user ? (
          <>
            <div
              className="flex flex-wrap gap-2"
              role="tablist"
              aria-label="User detail view"
            >
              <Button
                variant={!raw ? "primary" : "secondary"}
                role="tab"
                aria-selected={!raw}
                onClick={() => setRaw(false)}
              >
                Overview
              </Button>
              <Button
                variant={raw ? "primary" : "secondary"}
                role="tab"
                aria-selected={raw}
                onClick={() => setRaw(true)}
              >
                Safe JSON
              </Button>
              <Button
                className="ml-auto"
                variant="ghost"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(user.id)
                    .then(() => setNotice("User ID copied."))
                    .catch(() => setError("Clipboard access was unavailable."))
                }
              >
                Copy user ID
              </Button>
              {user.email&&<Button variant="ghost" onClick={()=>void navigator.clipboard.writeText(user.email).then(()=>setNotice('Email copied.')).catch(()=>setError('Clipboard access was unavailable.'))}>Copy email</Button>}
            </div>
            {raw ? (
              <pre className="max-h-96 overflow-auto rounded bg-surface-2 p-4 text-xs">
                {JSON.stringify(user, null, 2)}
              </pre>
            ) : (
              <>
                <dl className="divide-y divide-line">
                  {values.map(([label, value]) => (
                    <div
                      key={label}
                      className="grid grid-cols-[8rem_1fr] gap-3 py-3 text-sm"
                    >
                      <dt className="text-fg-muted">{label}</dt>
                      <dd className="break-all">{value}</dd>
                    </div>
                  ))}
                </dl>
                <section>
                  <h3 className="font-medium">Login methods</h3>
                  <p className="mt-1 text-xs text-fg-muted">
                    Enabled describes this project; Linked describes this
                    account.
                  </p>
                  <ul className="mt-2 divide-y divide-line">
                    {user.providers.map((provider) => (
                      <li
                        key={provider.method}
                        className="flex justify-between py-2 text-sm"
                      >
                        <span>
                          {(
                            {
                              email: "Email and password",
                              google: "Google",
                              bump: "Bump AI",
                              apple: "Apple",
                              microsoft: "Microsoft",
                            } as Record<string, string>
                          )[provider.method] || provider.method}
                        </span>
                        <span className="text-xs text-fg-muted">
                          {provider.enabled ? "Enabled" : "Disabled"} ·{" "}
                          {provider.linked ? "Linked" : "Not linked"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
                <Button
                  variant="secondary"
                  disabled={busy}
                  loading={busy}
                  onClick={() => {
                    setBusy(true);
                    void apiClient
                      .post(`${base}/${user.id}/revoke-sessions`)
                      .then(() => {
                        setNotice("All app sessions revoked.");
                        setRevision((value) => value + 1);
                        onChanged();
                      })
                      .catch((reason) => {if(reason instanceof ApiError&&[401,403].includes(reason.status))setUser(null);setError(reason.message);})
                      .finally(() => setBusy(false));
                  }}
                >
                  Revoke all sessions
                </Button>
              </>
            )}
          </>
        ) : (
          !error && (
            <p role="status" className="py-8 text-sm text-fg-muted">
              Loading account…
            </p>
          )
        )}
      </DialogContent>
    </Dialog>
  );
}
