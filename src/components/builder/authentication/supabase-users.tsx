"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import type { SupabaseAppUser, SupabaseAppUsersResponse, SupabaseProjectState } from "@/types/supabase";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { TableBody, TableCell, TableHead, TableHeaderCell, TableHeaderRow, TableRow } from "@/components/ui/table";
import { Tag } from "@/components/ui/tag";
import { getSupabaseSignupCounts, inviteSupabaseAppUser, listSupabaseAppUsers, setSupabaseAppUserAccess } from "@/lib/api/supabase";
import { relativeTime, shortDate } from "@/lib/format";
import { NoAppUsers, UserSignups } from "./users-overview";
import type { SignupBucket } from "./signup-chart";

const errorMessage = (error: unknown) => error instanceof Error ? error.message : "App users could not be loaded. Please try again.";
const isSuspended = (user: SupabaseAppUser) => Boolean(user.bannedUntil && new Date(user.bannedUntil).getTime() > Date.now());

/** Account actions are provider operations; this view never invents local users. */
export function SupabaseUsers({ projectId, state }: { projectId: string; state: SupabaseProjectState }) {
  if (!state.canManage) {
    return <p className="rounded-md border border-line bg-surface-1 p-4 text-sm leading-relaxed text-fg-muted">Only project owners and workspace admins can view and manage app users.</p>;
  }
  if (!state.userManagement?.available) {
    return <p className="rounded-md border border-line bg-surface-1 p-4 text-sm leading-relaxed text-fg-muted">App user management is unavailable. Check the connection under Connectors.</p>;
  }
  // The key also discards pending selection, pagination and drafts on project change.
  return <AppUserManagement key={projectId} projectId={projectId} state={state} />;
}

function AppUserManagement({ projectId, state }: { projectId: string; state: SupabaseProjectState }) {
  const [page, setPage] = React.useState(1);
  const [days, setDays] = React.useState(7);
  const [signupCounts, setSignupCounts] = React.useState<{ days: number; buckets?: SignupBucket[] }>();
  const [adding, setAdding] = React.useState(false);
  const [signupRevision, refreshSignups] = React.useReducer(value => value + 1, 0);
  const [data, setData] = React.useState<SupabaseAppUsersResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [email, setEmail] = React.useState("");
  const [busy, setBusy] = React.useState<"invite" | "access" | null>(null);
  const [accessTarget, setAccessTarget] = React.useState<{ user: SupabaseAppUser; suspended: boolean } | null>(null);
  const mountedRef = React.useRef(false);
  const requestRef = React.useRef(0);
  const mutationRef = React.useRef(0);
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const accessButtonsRef = React.useRef(new Map<string, HTMLButtonElement>());
  const selectedUserIdRef = React.useRef<string | null>(null);
  const emailId = React.useId();
  const headingId = React.useId();

  React.useEffect(() => {
    let current = true;
    setSignupCounts(undefined);
    void getSupabaseSignupCounts(projectId, days).then(
      result => { if (current) setSignupCounts({ days, buckets: result.buckets }); },
      () => { if (current) setSignupCounts({ days }); },
    );
    return () => { current = false; };
  }, [projectId, days, signupRevision]);

  const load = React.useCallback(async (requestedPage: number) => {
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const next = await listSupabaseAppUsers(projectId, requestedPage);
      if (mountedRef.current && requestRef.current === request) setData(next);
    } catch (reason) {
      if (mountedRef.current && requestRef.current === request) setError(errorMessage(reason));
    } finally {
      if (mountedRef.current && requestRef.current === request) setLoading(false);
    }
  }, [projectId]);

  React.useEffect(() => {
    mountedRef.current = true;
    void load(page);
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
      mutationRef.current += 1;
    };
  }, [load, page]);

  const invite = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const targetEmail = email.trim();
    if (!state.userManagement?.canInvite || !targetEmail || busy) return;
    const mutation = ++mutationRef.current;
    setBusy("invite");
    setError(null);
    setNotice(null);
    try {
      await inviteSupabaseAppUser(projectId, targetEmail);
      if (!mountedRef.current || mutationRef.current !== mutation) return;
      setEmail("");
      setAdding(false);
      setNotice(`Invitation sent to ${targetEmail}.`);
      refreshSignups();
      if (page === 1) await load(1);
      else {
        // The page effect invalidates this request, so release its pending state
        // before navigating to the first page.
        setBusy(null);
        setPage(1);
      }
    } catch (reason) {
      if (mountedRef.current && mutationRef.current === mutation) setError(errorMessage(reason));
    } finally {
      if (mountedRef.current && mutationRef.current === mutation) setBusy(null);
    }
  };

  const changeAccess = async () => {
    if (!accessTarget || busy) return;
    const target = accessTarget;
    const mutation = ++mutationRef.current;
    setBusy("access");
    setError(null);
    setNotice(null);
    try {
      await setSupabaseAppUserAccess(projectId, target.user.id, target.suspended);
      if (!mountedRef.current || mutationRef.current !== mutation) return;
      setNotice(target.suspended ? "User access suspended." : "User access restored.");
      await load(page);
      if (mountedRef.current && mutationRef.current === mutation) setAccessTarget(null);
    } catch (reason) {
      if (mountedRef.current && mutationRef.current === mutation) {
        setAccessTarget(null);
        setError(errorMessage(reason));
      }
    } finally {
      if (mountedRef.current && mutationRef.current === mutation) setBusy(null);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <UserSignups days={days} onDaysChange={setDays} buckets={signupCounts?.days === days ? signupCounts.buckets : undefined}
        loading={signupCounts?.days !== days} />
      <p className="-mt-3 text-xs text-fg-muted">Accounts and signups may include other apps sharing this authentication service.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={() => { setError(null); setAdding(true); }}>Add user</Button>
        <Button variant="ghost" size="icon-sm" aria-label="Refresh users" disabled={Boolean(busy) || loading}
          onClick={() => { void load(page); refreshSignups(); }}><RefreshCw /></Button>
      </div>
      <Dialog open={adding} onOpenChange={open => { if (!busy) { setAdding(open); setEmail(""); setError(null); } }}>
        <DialogContent>
          <DialogTitle>Add user</DialogTitle>
          <DialogDescription>{state.userManagement?.canInvite ? "Send an invitation with a link to set up an account." :
            "Publish your app and finish sign-in and email setup before inviting users."}</DialogDescription>
          <form onSubmit={event => void invite(event)} className="space-y-3">
            <Label htmlFor={emailId}>Email</Label>
            <Input id={emailId} name="email" type="email" required maxLength={254} value={email}
              onChange={event => setEmail(event.target.value)} placeholder="name@example.com" disabled={!state.userManagement?.canInvite || Boolean(busy)} />
            {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
            <Button type="submit" disabled={!state.userManagement?.canInvite || !email.trim()} loading={busy === "invite"}>Invite user</Button>
          </form>
        </DialogContent>
      </Dialog>

      {notice && <p role="status" className="break-words text-sm text-fg-muted">{notice}</p>}
      {error && !adding && <div role="alert" className="flex items-start justify-between gap-3 rounded-md border border-line bg-surface-1 p-3 text-sm text-danger-text"><span className="min-w-0 break-words">{error}</span><Button variant="ghost" size="sm" disabled={Boolean(busy) || loading} onClick={() => void load(page)}>Retry</Button></div>}
      <h3 id={headingId} ref={headingRef} tabIndex={-1} className="sr-only">App users</h3>

      {loading ? (
        <div role="status" className="flex items-center justify-center gap-2 rounded-md border border-line py-16 text-sm text-fg-muted"><Spinner /> Loading app users…</div>
      ) : error ? null : data?.users.length ? (
        <div role="region" aria-labelledby={headingId} tabIndex={0} className="max-w-full overflow-x-auto rounded-md border border-line focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas">
          <table aria-label="App user accounts" className="w-full min-w-[820px] border-collapse text-sm">
            <TableHead className="bg-surface-1">
              <TableHeaderRow>
                <TableHeaderCell scope="col">Account</TableHeaderCell>
                <TableHeaderCell scope="col">Status</TableHeaderCell>
                <TableHeaderCell scope="col">Email confirmation</TableHeaderCell>
                <TableHeaderCell scope="col" className="whitespace-nowrap">Joined</TableHeaderCell>
                <TableHeaderCell scope="col" className="whitespace-nowrap">Last sign-in</TableHeaderCell>
                <TableHeaderCell scope="col" className="text-right">Access</TableHeaderCell>
              </TableHeaderRow>
            </TableHead>
            <TableBody>
              {data.users.map((user) => {
                const suspended = isSuspended(user);
                return (
                  <TableRow key={user.id}>
                    <TableCell className="min-w-52 max-w-80 py-4">
                      <p className="break-all font-medium">{user.email || "No email address"}</p>
                      {!user.email && <p className="mt-1 break-all text-xs text-fg-subtle">{user.id}</p>}
                    </TableCell>
                    <TableCell><Tag variant={suspended ? "danger" : "default"}>{suspended ? "Suspended" : "Active"}</Tag></TableCell>
                    <TableCell className="text-fg-muted">{user.emailConfirmedAt ? "Confirmed" : "Unconfirmed"}</TableCell>
                    <TableCell className="whitespace-nowrap text-fg-muted">{user.createdAt ? <time dateTime={user.createdAt} title={new Date(user.createdAt).toLocaleString()}>{shortDate(user.createdAt)}</time> : "—"}</TableCell>
                    <TableCell className="whitespace-nowrap text-fg-muted">{user.lastSignInAt ? <time dateTime={user.lastSignInAt} title={new Date(user.lastSignInAt).toLocaleString()}>{relativeTime(user.lastSignInAt)}</time> : "Never"}</TableCell>
                    <TableCell className="text-right">
                      <Button
                        ref={(element) => { if (element) accessButtonsRef.current.set(user.id, element); else accessButtonsRef.current.delete(user.id); }}
                        variant="secondary"
                        size="sm"
                        disabled={Boolean(busy)}
                        aria-label={`${suspended ? "Restore" : "Suspend"} access for ${user.email || user.id}`}
                        onClick={() => { selectedUserIdRef.current = user.id; setAccessTarget({ user, suspended: !suspended }); }}
                      >{suspended ? "Restore access" : "Suspend access"}</Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </table>
        </div>
      ) : page === 1 ? <NoAppUsers /> : (
        <div className="flex flex-col items-center gap-2 rounded-md border border-line py-16 text-center">
          <p className="text-sm font-medium text-fg">No more users</p>
          <p className="max-w-xs px-3 text-xs leading-relaxed text-fg-muted">Go back to the previous page to see more accounts.</p>
        </div>
      )}

      {(page > 1 || data?.hasMore) && <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="secondary" size="sm" disabled={page === 1 || loading || Boolean(busy)} onClick={() => setPage((current) => current - 1)}><ChevronLeft /> Previous</Button>
        <p aria-live="polite" className="text-xs text-fg-muted">Page {data?.page ?? page}</p>
        <Button variant="secondary" size="sm" disabled={!data?.hasMore || loading || Boolean(busy) || Boolean(error)} onClick={() => setPage((current) => current + 1)}>Next <ChevronRight /></Button>
      </div>}
      <ConfirmDialog
        open={Boolean(accessTarget)}
        onOpenChange={(open) => { if (!open && !busy) setAccessTarget(null); }}
        title={accessTarget?.suspended ? "Suspend this user's access?" : "Restore this user's access?"}
        description={accessTarget?.suspended
          ? `Prevent ${accessTarget.user.email || "this user"} from signing in again. Existing access tokens may remain valid until they expire. This also affects other apps sharing the account.`
          : `Allow ${accessTarget?.user.email || "this user"} to sign in again. Their existing account and data will be kept.`}
        confirmText={accessTarget?.suspended ? "Suspend access" : "Restore access"}
        variant={accessTarget?.suspended ? "danger" : "default"}
        loading={busy === "access"}
        onConfirm={changeAccess}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const button = selectedUserIdRef.current ? accessButtonsRef.current.get(selectedUserIdRef.current) : null;
          (button && !button.disabled ? button : headingRef.current)?.focus();
        }}
      />
    </div>
  );
}
