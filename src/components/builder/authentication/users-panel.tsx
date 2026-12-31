"use client";
import * as React from "react";
import { RefreshCw } from "lucide-react";
import { apiClient,ApiError } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CapabilityEnable } from "../capability-enable";
import { NoAppUsers, UserSignups } from "./users-overview";
import { UserDetails } from "./user-details";
import {
  AccountPolicyFields,
  type AccountPolicy,
} from "./account-policy-fields";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
type User = {
  id: string;
  email: string;
  name: string;
  methods: string[];
  createdAt: string;
  lastSignInAt: string | null;
  verified: boolean;
  suspended: boolean;
  isAnonymous: boolean;
};
type List = {
  users: User[];
  total: number;
  page: number;
  perPage: number;
  buckets: Array<{ date: string; count: number }>;
};
type Configuration = {
  methods: string[];
  signupEnabled: boolean;
  allowAnonymous: boolean;
  available: Record<string, boolean>;
  localInbox: boolean;
  googleCallback: string;
  accountPolicy: AccountPolicy;
  configRevision: number;
  intent?: {
    id: string;
    prompt: string;
    status: "pending" | "dispatched";
    revision: number;
  } | null;
};
const labels: Record<string, string> = {
  email: "Email and password",
  google: "Google",
  bump: "Bump AI",
  apple: "Apple",
  microsoft: "Microsoft",
};
function since(value:string,now:number){const seconds=Math.max(0,Math.floor((now-new Date(value).getTime())/1000));if(seconds<60)return 'Just now';const [amount,unit]=seconds<3600?[Math.floor(seconds/60),'minute']:seconds<86400?[Math.floor(seconds/3600),'hour']:[Math.floor(seconds/86400),'day'];return new Intl.RelativeTimeFormat(undefined,{numeric:'auto'}).format(-Number(amount),unit as Intl.RelativeTimeFormatUnit);}
export function UsersPanel(props: {
  projectId: string;
  active: boolean;
  generationDisabledReason?: string | null;
  onAddAuthentication: (prompt: string) => void;
}) {
  return <UsersWorkspace key={props.projectId} {...props} />;
}
function UsersWorkspace({
  projectId,
  active,
  generationDisabledReason,
  onAddAuthentication,
}: {
  projectId: string;
  active: boolean;
  generationDisabledReason?: string | null;
  onAddAuthentication: (prompt: string) => void;
}) {
  const base = `/api/projects/${projectId}/users`;
  const [now,setNow]=React.useState(Date.now);
  React.useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),60000);return()=>clearInterval(timer);},[]);
  const [config, setConfig] = React.useState<Configuration | null>(null),
    [list, setList] = React.useState<List | null>(null);
  const [page, setPage] = React.useState(1),
    [perPage, setPerPage] = React.useState(25),
    [days, setDays] = React.useState(7),
    [search, setSearch] = React.useState("");
  const [loading, setLoading] = React.useState(true),
    [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState(""),
    [notice, setNotice] = React.useState("");
  const [dialog, setDialog] = React.useState<
    "add" | "settings" | "inbox" | null
  >(null);
  const [mode, setMode] = React.useState<"invite" | "create">("invite"),
    [email, setEmail] = React.useState(""),
    [password, setPassword] = React.useState("");
  const [methods, setMethods] = React.useState<string[]>([]),
    [signup, setSignup] = React.useState(true);
  const [messages, setMessages] = React.useState<
    Array<{ _id: string; recipient: string; subject: string; text: string }>
  >([]);
  const [revision, setRevision] = React.useState(0);
  const [policy, setPolicy] = React.useState<AccountPolicy | null>(null);
  const [settingsRevision, setSettingsRevision] = React.useState(0);
  const [allowAnonymous, setAllowAnonymous] = React.useState(false);
  const [deleteUser, setDeleteUser] = React.useState<User | null>(null);
  const [detailId, setDetailId] = React.useState<string | null>(null);
  const emailId = React.useId();
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  React.useEffect(() => {
    if (!active) return;
    let live = true;
    setLoading(true);
    setError("");
    const timer = setTimeout(
      () => {
        void Promise.all([
          apiClient.get<Configuration>(`${base}/settings`),
          apiClient.get<List>(
            `${base}?page=${page}&perPage=${perPage}&days=${days}&search=${encodeURIComponent(search)}`,
          ),
        ])
          .then(([settings, data]) => {
            if (live) {
              setConfig(settings);
              setList(data);
              if (data.total > 0 && page > Math.ceil(data.total / perPage))
                setPage(Math.ceil(data.total / perPage));
            }
          })
          .catch((reason) => {
            if (live) {
              setList(null);
              setConfig(null);
              setDetailId(null);
              setError(
                reason instanceof Error
                  ? reason.message
                  : "Users could not be loaded.",
              );
            }
          })
          .finally(() => {
            if (live) setLoading(false);
          });
      },
      search ? 250 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [active, base, page, perPage, days, search, revision]);
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      setRevision((value) => value + 1);
    } catch (reason) {
      if(reason instanceof ApiError&&[401,403].includes(reason.status)){setList(null);setConfig(null);setDetailId(null);setDialog(null);setPassword('');setDeleteUser(null);}
      setError(reason instanceof Error ? reason.message : "The action failed.");
    } finally {
      setBusy(false);
    }
  }
  function close() {
    if (!busy) {
      setDialog(null);
      setPassword("");
      setError("");
    }
  }
  async function dispatchIntent(
    intent: NonNullable<Configuration["intent"]>,
    retry = false,
  ) {
    if (generationDisabledReason) {
      setNotice(
        "Settings saved. Apply the pending sign-in update when the builder is available.",
      );
      return;
    }
    const result = await apiClient.post<{
      intent: NonNullable<Configuration["intent"]>;
    }>(`${base}/settings/intent/${intent.id}/claim`, { retry });
    if (!mounted.current) return;
    onAddAuthentication(result.intent.prompt);
    setNotice("Sign-in update sent to the builder.");
  }
  const pendingIntent = config?.intent;
  const pendingUpdate = pendingIntent && (
    <div className="rounded-lg border border-line p-4 text-sm">
      <p>{pendingIntent.status === "pending" ? "A sign-in page update is pending."
        : "A sign-in page update was sent to the builder. If it failed, retry when the builder is idle."}</p>
      <Button className="mt-3" variant="secondary" size="sm" disabled={busy || Boolean(generationDisabledReason)}
        onClick={() => void run(() => dispatchIntent(pendingIntent, pendingIntent.status === "dispatched"))}>
        {pendingIntent.status === "pending" ? "Apply sign-in update" : "Retry sign-in update"}
      </Button>
    </div>
  );
  if (!config && (loading || error)) {
    return <div className="mx-auto max-w-5xl space-y-3 p-5">
      <h2 className="text-lg font-semibold">Users</h2>
      {loading ? <p role="status" className="text-sm text-fg-muted">Loading users…</p> :
        <>
          <p role="alert" className="text-sm text-danger-text">{error}</p>
          <Button variant="secondary" size="sm" onClick={() => setRevision(value => value + 1)}>Try again</Button>
        </>}
    </div>;
  }
  if (config && !config.methods.length && !config.allowAnonymous && list?.total === 0 && !search) {
    return <CapabilityEnable capability="auth" onEnable={() => onAddAuthentication("Enable user accounts for this project.")}
      disabledReason={generationDisabledReason} busy={busy}>
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      {notice && <p role="status" className="text-sm text-fg-muted">{notice}</p>}
      {pendingUpdate}
    </CapabilityEnable>;
  }
  return (
    <div className="h-full overflow-auto p-5 @container">
      <div className="mx-auto flex max-w-5xl flex-col gap-6">
        <header className="flex items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              Users
            </h2>
            <p className="mt-1 text-sm text-fg-muted">
              Manage your app’s users and view signups over time.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={!config || busy}
            onClick={() => {
              setMethods(config!.methods);
              setSignup(config!.signupEnabled);
              setPolicy(config!.accountPolicy);
              setSettingsRevision(config!.configRevision);
              setAllowAnonymous(config!.allowAnonymous);
              setDialog("settings");
            }}
          >
            Settings
          </Button>
        </header>
        {error && !dialog && (
          <p role="alert" className="text-sm text-danger-text">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="text-sm text-fg-muted">
            {notice}
          </p>
        )}
        {pendingUpdate}
        <UserSignups days={days} onDaysChange={setDays} buckets={list?.buckets} loading={loading} />
        <div className="flex flex-wrap justify-between gap-3">
          <div className="flex gap-2">
            <Button
              variant="secondary" size="sm"
              disabled={!config?.methods.includes("email") || busy}
              onClick={() => {
                setEmail("");
                setPassword("");
                setError("");
                setDialog("add");
              }}
            >
              Add user
            </Button>
            <Button
              variant="ghost"
              aria-label="Refresh users"
              disabled={loading || busy}
              onClick={() => setRevision((value) => value + 1)}
            >
              <RefreshCw />
            </Button>
          </div>
          <Input
            aria-label="Search users"
            placeholder="Search users…"
            className="max-w-xs"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
        </div>
        {!loading && list?.total === 0 && !search ? <NoAppUsers /> : <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-left text-sm">
            <thead className="text-fg-muted">
              <tr>
                {["Name", "Login methods", "Last signed in", "Access"].map(
                  (label) => (
                    <th key={label} className="px-4 py-3 font-medium">
                      {label}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {!loading &&
                list?.users.map((user) => (
                  <tr key={user.id} className="border-t border-line">
                    <td className="px-4 py-4">
                      <button
                        className="font-medium hover:underline text-left"
                        onClick={() => setDetailId(user.id)}
                      >
                        <span>{user.name || user.email || 'Guest'}</span>
                        {user.name&&user.email&&<span className="mt-1 block text-xs font-normal text-fg-muted">{user.email}</span>}
                      </button>
                      <p className="mt-1 text-xs text-fg-muted">
                        {user.isAnonymous
                          ? "Guest account"
                          : user.verified
                            ? "Verified"
                            : "Awaiting verification"}
                      </p>
                    </td>
                    <td className="px-4 py-4">
                      <div className="flex flex-wrap gap-1">{user.methods.map(method=><span key={method} className="rounded border border-line bg-surface-2 px-2 py-1 text-xs">{labels[method]||method}</span>)}</div>
                    </td>
                    <td className="px-4 py-4 text-fg-muted" title={user.lastSignInAt?new Date(user.lastSignInAt).toLocaleString():undefined}>
                      {user.lastSignInAt
                        ? since(user.lastSignInAt,now)
                        : "Never"}
                    </td>
                    <td className="px-4 py-4">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await apiClient.patch(`${base}/${user.id}/access`, {
                              suspended: !user.suspended,
                            });
                            setNotice(
                              user.suspended
                                ? "Access restored."
                                : "Access suspended and sessions revoked.",
                            );
                          })
                        }
                      >
                        {user.suspended ? "Restore" : "Suspend"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => setDeleteUser(user)}
                      >
                        Delete
                      </Button>
                    </td>
                  </tr>
                ))}
              {!loading && !list?.users.length && (
                <tr>
                  <td colSpan={4} className="p-10 text-center text-fg-muted">
                    {search
                      ? "No matching users."
                      : "No users yet. Accounts will appear here when people sign up."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>}
        {Boolean(list?.total || search) && <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-fg-muted">
          <Button
            variant="ghost"
            size="sm"
            disabled={page === 1 || loading}
            onClick={() => setPage((value) => value - 1)}
          >
            Previous
          </Button>
          <label>
            Rows per page{" "}
            <select
              aria-label="Users per page"
              value={perPage}
              onChange={(event) => {
                setPerPage(Number(event.target.value));
                setPage(1);
              }}
              className="rounded border border-line bg-surface-2 p-2"
            >
              {[10, 25, 50, 100].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <span>
            {list?.total
              ? `${(page - 1) * perPage + 1}–${Math.min(page * perPage, list.total)} of ${list.total}`
              : "0 users"}{" "}
            · Page {page} of{" "}
            {Math.max(1, Math.ceil((list?.total || 0) / perPage))}
          </span>
          <Button
            variant="ghost"
            size="sm"
            disabled={loading || !list || page * list.perPage >= list.total}
            onClick={() => setPage((value) => value + 1)}
          >
            Next
          </Button>
        </div>}
        {config?.localInbox && (
          <Button
            variant="ghost"
            onClick={() =>
              void run(async () => {
                const result = await apiClient.get<{
                  messages: typeof messages;
                }>(`${base}/inbox`);
                setMessages(result.messages);
                setDialog("inbox");
              })
            }
          >
            Development inbox
          </Button>
        )}
      </div>
      <UserDetails
        base={base}
        userId={detailId}
        onClose={() => setDetailId(null)}
        onChanged={() => setRevision((value) => value + 1)}
      />
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-auto">
          <DialogTitle>
            {dialog === "add"
              ? "Add user"
              : dialog === "settings"
                ? "User settings"
                : "Development inbox"}
          </DialogTitle>
          <DialogDescription>
            {dialog === "inbox"
              ? "Local test emails are captured here and are not sent to real inboxes."
              : dialog === "add"
                ? "Invite someone or create an account directly."
                : "Choose how visitors sign in to this app."}
          </DialogDescription>
          {error && (
            <p role="alert" className="text-sm text-danger-text">
              {error}
            </p>
          )}
          {dialog === "add" && (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  await apiClient.post(base, {
                    mode,
                    email,
                    ...(mode === "create" ? { password } : {}),
                  });
                  setPassword("");
                  setDialog(null);
                  setPage(1);
                  setNotice(
                    mode === "invite"
                      ? "Invitation email sent."
                      : "User created.",
                  );
                });
              }}
            >
              <div className="flex gap-2">
                {(["invite", "create"] as const).map((value) => (
                  <Button
                    key={value}
                    type="button"
                    variant={mode === value ? "primary" : "secondary"}
                    disabled={busy}
                    onClick={() => {
                      setMode(value);
                      setPassword("");
                    }}
                  >
                    {value === "invite" ? "Send invitation" : "Create new user"}
                  </Button>
                ))}
              </div>
              <div>
                <Label htmlFor={emailId}>Email</Label>
                <Input
                  id={emailId}
                  type="email"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="off"
                  maxLength={254}
                  disabled={busy}
                />
              </div>
              {mode === "create" && (
                <div>
                  <Label htmlFor={`${emailId}-password`}>Password</Label>
                  <Input
                    id={`${emailId}-password`}
                    type="password"
                    required
                    minLength={config?.accountPolicy.passwordMinLength || 12}
                    maxLength={128}
                    autoComplete="new-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    disabled={busy}
                  />
                  <p className="mt-2 text-xs text-fg-muted">
                    At least {config?.accountPolicy.passwordMinLength || 12}{" "}
                    characters and the configured character requirements. This
                    account is confirmed immediately.
                  </p>
                </div>
              )}
              <Button type="submit" loading={busy}>
                {mode === "invite" ? "Send invitation" : "Create new user"}
              </Button>
            </form>
          )}
          {dialog === "settings" && config && (
            <div className="space-y-5">
              {["email", "google", "bump", "apple", "microsoft"].map(
                (method) => (
                  <div key={method}>
                    <label className="flex items-center gap-3 text-sm">
                      <input
                        type="checkbox"
                        checked={methods.includes(method)}
                        disabled={
                          busy ||
                          (!methods.includes(method) &&
                            !config.available[method])
                        }
                        onChange={(event) =>
                          setMethods((current) =>
                            event.target.checked
                              ? [...current, method]
                              : current.filter((value) => value !== method),
                          )
                        }
                      />
                      {labels[method]}
                      <span className="ml-auto text-xs text-fg-muted">
                        {config.available[method]
                          ? methods.includes(method)
                            ? "Enabled"
                            : "Disabled"
                          : "Needs configuration"}
                      </span>
                    </label>
                    {method === "google" && !config.available.google && (
                      <p className="mt-2 text-xs text-fg-muted">
                        Google OAuth credentials need to be configured for this
                        environment. Callback:{" "}
                        <span className="break-all">
                          {config.googleCallback}
                        </span>
                      </p>
                    )}
                  </div>
                ),
              )}
              <label className="flex items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  checked={signup}
                  disabled={busy}
                  onChange={(event) => setSignup(event.target.checked)}
                />
                Allow public signup
              </label>
              {policy && (
                <AccountPolicyFields
                  value={policy}
                  onChange={setPolicy}
                  disabled={busy}
                />
              )}
              <label className="flex items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  checked={allowAnonymous}
                  disabled={busy}
                  onChange={(event) => setAllowAnonymous(event.target.checked)}
                />
                Allow anonymous users to sign in
              </label>
              <p className="text-xs text-fg-muted">
                Guests have a real project identity. Data access requires
                explicit guest policies; verified email upgrade preserves
                ownership. Guest accounts are cleaned up after 30 days.
              </p>
              <Button
                loading={busy}
                onClick={() =>
                  void run(async () => {
                    const result = await apiClient.patch<{
                      intent?: NonNullable<Configuration["intent"]>;
                    }>(`${base}/settings`, {
                      methods,
                      signupEnabled: signup,
                      accountPolicy: policy,
                      expectedRevision: settingsRevision,
                      allowAnonymous,
                    });
                    setDialog(null);
                    setNotice("Sign-in settings saved.");
                    if (result.intent) await dispatchIntent(result.intent);
                  })
                }
              >
                Save settings
              </Button>
              <div className="border-t border-line pt-4">
                <Button
                  variant="secondary"
                  disabled={busy || Boolean(generationDisabledReason)}
                  onClick={() => {
                    setDialog(null);
                    onAddAuthentication("Use setup_app_auth to add or update Bump-managed visitor login with email/password, Continue with Google and Continue with Bump AI. Integrate the returned components with this app's existing design and private routes. Include verification, recovery, invitations, sign-out and persistent sessions. Follow returned provider availability; do not use Supabase authentication.");
                  }}
                >
                  Add or update login pages
                </Button>
              </div>
            </div>
          )}
          {dialog === "inbox" && (
            <div className="space-y-4">
              {messages.length ? (
                messages.map((message) => (
                  <article
                    key={message._id}
                    className="border-b border-line pb-4"
                  >
                    <h3 className="text-sm font-medium">{message.subject}</h3>
                    <p className="text-xs text-fg-muted">
                      To: {message.recipient}
                    </p>
                    <pre className="mt-2 whitespace-pre-wrap break-all text-xs">
                      {message.text}
                    </pre>
                  </article>
                ))
              ) : (
                <p className="text-sm text-fg-muted">No test emails yet.</p>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={Boolean(deleteUser)}
        onOpenChange={(open) => !busy && !open && setDeleteUser(null)}
        title="Delete this app user?"
        description={`This revokes access for ${deleteUser?.email || "this account"}. Application records are preserved and will not transfer to a new signup.`}
        confirmText="Delete user"
        loading={busy}
        onConfirm={async () => {
          if (!deleteUser) return;
          await run(async () => {
            await apiClient.delete(`${base}/${deleteUser.id}`);
            setDeleteUser(null);
            setNotice("User removed and access revoked.");
          });
        }}
      />
    </div>
  );
}
