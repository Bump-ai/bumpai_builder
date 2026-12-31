"use client";

import * as React from "react";
import Link from "next/link";
import { Check, MessageCircle } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { apiClient, isApiEnabled } from "@/lib/api/client";
import { acceptWorkspaceInvitation, declineWorkspaceInvitation, listReceivedWorkspaceInvitations } from "@/lib/api/workspaces";
import { useWorkspace } from "@/contexts/workspace-context";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import type { WorkspaceInvitation } from "@/types";

type CommentNotice = {
  id: string; projectId: string; projectName: string; threadId: string;
  kind: "comment" | "reply" | "mention"; createdAt: string; readAt?: string;
};
type ReferralNotice = {
  id: string; workspaceName: string; credits: number;
  kind: "referral_subscribed" | "referral_renewed"; createdAt: string; readAt?: string;
};
type Notice = CommentNotice | ReferralNotice;
const endpoint = "/api/inbox/notifications";
const messages = { comment: "New preview comment", reply: "New reply to a preview comment", mention: "You were mentioned in a preview comment" };

export function usePreviewInbox() {
  const [notifications, setNotifications] = React.useState<Notice[]>([]);
  const [invites, setInvites] = React.useState<WorkspaceInvitation[]>([]);
  const [error, setError] = React.useState(false);
  const [loaded, setLoaded] = React.useState(false);
  const version = React.useRef(0);
  const load = React.useCallback(async () => {
    if (!isApiEnabled()) {
      setLoaded(true);
      return;
    }
    const request = ++version.current;
    const [items, invitations] = await Promise.allSettled([
      apiClient.get<{ notifications: Notice[] }>(endpoint),
      listReceivedWorkspaceInvitations(),
    ]);
    if (version.current !== request) return;
    if (items.status === "fulfilled") setNotifications(items.value?.notifications ?? []);
    if (invitations.status === "fulfilled") setInvites(invitations.value);
    setError(items.status === "rejected" || invitations.status === "rejected");
    setLoaded(true);
  }, []);
  React.useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);
  const markRead = async (id: string) => {
    try {
      await apiClient.patch(endpoint + "/" + id);
      version.current++;
      setNotifications(current => current.map(item => (id === "all" || item.id === id) && !item.readAt ? { ...item, readAt: new Date().toISOString() } : item));
    } catch { setError(true); }
  };
  return { notifications, invites, error, loaded, load, markRead, unread: notifications.filter(item => !item.readAt).length };
}

export function PreviewCommentInbox({ inbox, open, onOpenChange, onCloseAutoFocus }: {
  inbox: ReturnType<typeof usePreviewInbox>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const [tab, setTab] = React.useState<"inbox" | "news">("inbox");
  const [pending, setPending] = React.useState<string | null>(null);
  const [decline, setDecline] = React.useState<WorkspaceInvitation | null>(null);
  const { refresh, setActiveWorkspaceId } = useWorkspace();
  const { notifications, invites, error, loaded, unread, load, markRead } = inbox;
  const respond = async (invite: WorkspaceInvitation, accept: boolean) => {
    if (pending) return;
    setPending(invite.id);
    try {
      if (accept) {
        const { workspaceId } = await acceptWorkspaceInvitation(invite.id);
        try {
          await refresh();
          setActiveWorkspaceId(workspaceId);
        } catch {
          toast({ title: "Workspace joined. Refresh the page to load it.", variant: "info" });
        }
      } else {
        await declineWorkspaceInvitation(invite.id);
      }
      setDecline(null);
      toast({ title: accept ? "Invitation accepted" : "Invitation declined" });
    } catch {
      toast({ title: "Couldn't update the invitation", variant: "destructive" });
    } finally {
      await load();
      setPending(null);
    }
  };
  return <><Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-w-[440px] gap-0 p-0" onCloseAutoFocus={onCloseAutoFocus}>
      <DialogTitle className="sr-only">Inbox</DialogTitle>
      <DialogDescription className="sr-only">Project notifications, workspace invitations, and referral rewards</DialogDescription>
      <div className="flex items-center gap-1 border-b border-line px-3 py-2 pr-12">
        <button type="button" aria-pressed={tab === "inbox"} onClick={() => setTab("inbox")} className="rounded-md px-2.5 py-1.5 text-sm aria-pressed:bg-surface-3">Inbox</button>
        <button type="button" aria-pressed={tab === "news"} onClick={() => setTab("news")} className="rounded-md px-2.5 py-1.5 text-sm aria-pressed:bg-surface-3">What’s new</button>
      </div>
      {tab === "news" ? <div className="p-6 text-sm text-fg-muted">No product updates to show. <Link href="/blog" className="underline" onClick={() => onOpenChange(false)}>Visit the Bump AI blog</Link></div> :
      <div className="max-h-[min(65vh,420px)] min-h-24 overflow-auto">
        {unread > 0 && <button type="button" onClick={() => void markRead("all")} className="mx-4 my-2 text-xs text-brand-text hover:underline">Mark all as read</button>}
        {error && <p role="alert" className="p-4 text-sm text-fg-muted">Couldn't refresh the inbox. <button type="button" onClick={() => void load()} className="underline">Retry</button></p>}
        {!error && notifications.length === 0 && invites.length === 0 && <p className="p-6 text-sm text-fg-muted">{loaded ? "You're all caught up." : "Loading notifications…"}</p>}
        {invites.map(invite => <div key={invite.id} className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3 text-sm">
          <div className="min-w-0 flex-1">
            <span className="block font-medium">{invite.workspaceName} invitation</span>
            <span className="text-xs text-fg-muted">Invited by {invite.inviterName} as {invite.role}</span>
          </div>
          <Button size="sm" variant="ghost" disabled={Boolean(pending)} onClick={() => setDecline(invite)}>Decline</Button>
          <Button size="sm" disabled={Boolean(pending)} onClick={() => void respond(invite, true)}>Accept</Button>
        </div>)}
        {notifications.map(item => "credits" in item ? (
          <div key={item.id} className="flex items-start gap-3 border-b border-line px-4 py-3 last:border-0">
            <div className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand-text" aria-hidden>
              <Check className="size-4" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-fg">{item.kind === "referral_subscribed" ? "Referral subscribed" : "Referral renewed"}</p>
              <p className="break-words text-xs leading-5 text-fg-muted">Credited to {item.workspaceName}</p>
              <time dateTime={item.createdAt} className="block text-xs text-fg-muted">{new Date(item.createdAt).toLocaleDateString()}</time>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <span className="rounded-full bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand-text">+{item.credits} credits</span>
              {!item.readAt && <button type="button" onClick={() => void markRead(item.id)}
                className="rounded text-xs text-fg-muted underline-offset-2 hover:text-fg hover:underline focus-visible:outline-2 focus-visible:outline-brand">
                Mark as read
              </button>}
            </div>
          </div>
        ) : <Link key={item.id} href={"/projects/" + encodeURIComponent(item.projectId) + "/builder?comment=" + encodeURIComponent(item.threadId)}
          onClick={() => { onOpenChange(false); if (!item.readAt) void markRead(item.id); }}
          className="flex items-start gap-3 border-b border-line px-4 py-3 text-fg last:border-0 hover:bg-surface-3">
          <MessageCircle className="mt-0.5 size-4 shrink-0 text-brand-text" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{messages[item.kind]}</span>
            <span className="block truncate text-xs text-fg-muted">{item.projectName}</span>
            <time dateTime={item.createdAt} className="text-xs text-fg-muted">{new Date(item.createdAt).toLocaleDateString()}</time>
          </span>
          {!item.readAt && <span aria-label="Unread" className="mt-1 size-2 shrink-0 rounded-full bg-brand" />}
        </Link>)}
      </div>}
    </DialogContent>
  </Dialog>
  <ConfirmDialog open={decline !== null} onOpenChange={next => { if (!next && !pending) setDecline(null); }}
    title="Decline this invitation?" description={decline ? `You can join ${decline.workspaceName} later if invited again.` : undefined}
    confirmText="Decline invitation" variant="danger" loading={Boolean(pending)}
    onConfirm={() => { if (decline) return respond(decline, false); }} />
  </>;
}
