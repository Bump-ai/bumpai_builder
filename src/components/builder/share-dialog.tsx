"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, ChevronRight, Link2, Loader2, LockKeyhole, Users } from "lucide-react";
import type { WorkspaceRole } from "@/types";
import * as Dialog from "@radix-ui/react-dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Avatar } from "@/components/ui/avatar";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyState } from "@/components/ui/empty-state";
import { CopyButton } from "@/components/common/copy-button";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  changeCollaboratorRole,
  generateInviteLink,
  generatePreviewLink,
  getShareAccess,
  inviteByEmail,
  removeCollaborator,
  revokeShareInvite,
  updatePreviewLink,
  type ShareAccess,
} from "@/lib/api/share";

const SHARE_ROLES = [
  { value: "editor", label: "Can edit", description: "Edit the project and its settings" },
  { value: "viewer", label: "Can view", description: "Can view project but can’t modify" },
] as const;
const ROLE_LABELS: Record<WorkspaceRole, string> = {
  owner: "Owner",
  admin: "Admin",
  editor: "Can edit",
  viewer: "Can view",
};
const EMPTY: ShareAccess = { owner: null, collaborators: [], emailInvites: [], previewTokens: [] };

function ShareRoleSelect({ label, value, canAssignViewer, onValueChange, inline = false, disabled = false }: {
  label: string;
  value?: WorkspaceRole;
  canAssignViewer: boolean;
  onValueChange: (role: WorkspaceRole) => void;
  inline?: boolean;
  disabled?: boolean;
}) {
  return (
    <Select value={value ?? ""} disabled={disabled} onValueChange={role => {
      if (role === "editor" || (role === "viewer" && canAssignViewer)) onValueChange(role);
    }}>
      <SelectTrigger aria-label={label} className={cn(
        "h-8 w-auto shrink-0 gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0 text-[13px] font-medium [&>svg]:size-3.5",
        inline && "-ml-1 h-6 gap-1 rounded-md border-transparent bg-transparent px-1 hover:bg-surface-3",
      )}>
        <SelectValue placeholder="Choose access">{value ? ROLE_LABELS[value] : undefined}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end" collisionPadding={12} className="z-[60] w-56 max-w-[calc(100vw-1.5rem)] rounded-xl p-1">
        {SHARE_ROLES.map(role => (
          <SelectItem key={role.value} value={role.value} textValue={role.label}
            disabled={role.value === "viewer" && !canAssignViewer}
            className="py-2 pr-2.5 data-[disabled]:opacity-100 [&>span:last-child]:top-3">
            <span className="flex items-center gap-2 text-[13px] font-semibold leading-5 text-fg">
              {role.label}
              {role.value === "viewer" && (
                <span className="inline-flex items-center gap-1 rounded-full bg-surface-3 px-1.5 text-[10px] font-medium leading-4 text-fg-muted">
                  {!canAssignViewer && <LockKeyhole className="size-2.5" aria-hidden />}
                  Paid plan
                </span>
              )}
            </span>
            <span className="block text-xs font-normal leading-4 text-fg-muted">{role.description}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function ShareDialog({ open, onOpenChange, projectId, workspaceName }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  workspaceName?: string;
}) {
  const [view, setView] = React.useState<"main" | "people" | "preview">("main");
  const [access, setAccess] = React.useState<ShareAccess>(EMPTY);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  const load = React.useCallback(async () => {
    setLoading(true);
    try { setAccess(await getShareAccess(projectId)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Couldn't load project access."); }
    finally { setLoading(false); }
  }, [projectId]);

  React.useEffect(() => {
    if (!open) return;
    setView("main");
    setError("");
    void load();
  }, [open, load]);

  return <Dialog.Root open={open} onOpenChange={onOpenChange} modal={false}>
    <Dialog.Portal>
      <Dialog.Content aria-describedby={undefined} className="fixed right-2 top-14 z-50 max-h-[calc(100dvh-4rem)] w-[min(420px,calc(100vw-1rem))] overflow-auto rounded-2xl border border-line bg-surface-1 p-4 shadow-overlay outline-none sm:right-4">
        <div className="mb-4 flex items-center gap-3">
          {view !== "main" && <button type="button" aria-label="Back" onClick={() => { setView("main"); setError(""); }}
            className="grid size-7 place-items-center rounded-full text-fg-muted hover:bg-surface-3 hover:text-fg"><ArrowLeft className="size-4" /></button>}
          <Dialog.Title className="text-base font-semibold text-fg">
            {view === "preview" ? "Preview link" : view === "people" ? "People & invitations" : "Share project"}
          </Dialog.Title>
        </div>
        {error && <p role="alert" className="mb-3 text-sm text-danger-text">{error}</p>}
        {view === "main" && <ShareMain projectId={projectId} access={access} workspaceName={workspaceName}
          onPeople={() => setView("people")} onPreview={() => { setError(""); setView("preview"); }} reload={load} onError={setError} />}
        {view === "people" && <PeopleView projectId={projectId} access={access} loading={loading} onChanged={load} onError={setError} />}
        {view === "preview" && <PreviewLinks projectId={projectId} links={access.previewTokens} reload={load} onError={setError} />}
        {view !== "preview" && access.canAssignViewer === false && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-1 border-t border-line pt-2 text-xs text-fg-muted">
            <span>Can view is included with Solo and Team.</span>
            <Link href="/pricing" target="_blank" rel="noreferrer" className="font-medium text-brand-text hover:underline">See paid plans</Link>
          </div>
        )}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function ShareMain({ projectId, access, workspaceName, onPeople, onPreview, reload, onError }: {
  projectId: string;
  access: ShareAccess;
  workspaceName?: string;
  onPeople: () => void;
  onPreview: () => void;
  reload: () => Promise<void>;
  onError: (error: string) => void;
}) {
  const [email, setEmail] = React.useState("");
  const [role, setRole] = React.useState<WorkspaceRole>("editor");
  const [selectedInviteRole, setInviteRole] = React.useState<WorkspaceRole>();
  const [inviteUrl, setInviteUrl] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [creatingLink, setCreatingLink] = React.useState(false);
  const canAssignViewer = access.canAssignViewer === true;
  const inviteRole = selectedInviteRole ?? (canAssignViewer ? "viewer" : undefined);
  const emailRoleAllowed = role !== "viewer" || canAssignViewer;
  const invite = async () => {
    if (busy || !emailRoleAllowed) return;
    setBusy(true);
    onError("");
    try {
      if (!await inviteByEmail(projectId, email.trim(), role)) throw new Error("Invitations are unavailable.");
      setEmail("");
      toast({ title: "Invitation sent", variant: "success" });
      await reload();
    } catch (reason) { onError(reason instanceof Error ? reason.message : "Couldn't send the invitation."); }
    finally { setBusy(false); }
  };
  const createInvite = async () => {
    if (creatingLink || !inviteRole || (inviteRole === "viewer" && !canAssignViewer)) return;
    setCreatingLink(true);
    onError("");
    try {
      const link = await generateInviteLink(projectId, inviteRole);
      if (!link) throw new Error("Invite links are unavailable.");
      setInviteUrl(link.url);
    } catch (reason) { onError(reason instanceof Error ? reason.message : "Couldn't create an invite link."); }
    finally { setCreatingLink(false); }
  };
  return <div className="space-y-4">
    <form className="flex items-center gap-2" onSubmit={event => { event.preventDefault(); void invite(); }}>
      <Input aria-label="Invite by email" type="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="Invite by email" required className="h-8 min-w-0 flex-1 rounded-full" />
      <ShareRoleSelect label="Invitation role" value={role} canAssignViewer={canAssignViewer} onValueChange={setRole} />
      <Button type="submit" size="sm" disabled={!email.trim() || !emailRoleAllowed} loading={busy} className="shrink-0 rounded-full">Invite</Button>
    </form>
    <div className="flex items-center gap-3">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-3 text-fg-muted"><Link2 className="size-4" /></span>
      <div className="min-w-0 flex-1 text-sm">
        <p className="text-fg-muted">Invite link</p>
        <ShareRoleSelect label="Invite link role" value={inviteRole} canAssignViewer={canAssignViewer} disabled={creatingLink} inline
          onValueChange={value => { setInviteRole(value); setInviteUrl(""); }} />
      </div>
      <Button variant="secondary" size="sm" className="rounded-full" loading={creatingLink}
        disabled={!inviteRole || (inviteRole === "viewer" && !canAssignViewer)} onClick={() => void createInvite()}>Create</Button>
    </div>
    {inviteUrl && <div className="flex min-w-0 gap-2"><Input value={inviteUrl} readOnly aria-label="Invite link URL" /><CopyButton value={inviteUrl} label="Copy invite link" /></div>}
    {access.owner && <Person name={access.owner.name} email={access.owner.email} trailing={<span className="text-xs text-fg-muted">Owner</span>} />}
    {workspaceName && <div className="space-y-2">
      <p className="text-xs text-fg-muted">Workspace access</p>
      <div className="flex items-center gap-3">
        <Avatar name={workspaceName} size="sm" className="shrink-0" />
        <p className="min-w-0 truncate text-sm font-medium text-fg">{workspaceName}</p>
      </div>
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button variant="ghost" size="sm" onClick={onPeople}><Users /> People &amp; invitations <ChevronRight /></Button>
      <Button variant="secondary" size="sm" onClick={onPreview} className="rounded-full">Share a preview link</Button>
    </div>
  </div>;
}

function PreviewLinks({ projectId, links, reload, onError }: {
  projectId: string;
  links: ShareAccess["previewTokens"];
  reload: () => Promise<void>;
  onError: (error: string) => void;
}) {
  const [name, setName] = React.useState("");
  const [allowComments, setAllowComments] = React.useState(true);
  const [url, setUrl] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const change = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    onError("");
    try { await action(); await reload(); }
    catch (reason) { onError(reason instanceof Error ? reason.message : "Couldn't save the preview link."); }
    finally { setBusy(false); }
  };
  return <div className="space-y-4">
    <form className="space-y-4" onSubmit={event => {
      event.preventDefault();
      void change(async () => {
        const link = await generatePreviewLink(projectId, { name, allowComments });
        if (!link) throw new Error("Preview links are unavailable.");
        setUrl(link.url);
        setName("");
      });
    }}>
      <Input aria-label="Link name (optional)" placeholder="Link name (optional)" className="h-8 rounded-full" value={name} onChange={event => setName(event.target.value)} maxLength={80} />
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="allow-preview-comments">Allow comments</Label>
        <Switch id="allow-preview-comments" checked={allowComments} onCheckedChange={setAllowComments} />
      </div>
      <p className="text-xs text-fg-muted">Anyone with the link can open the preview for 7 days.</p>
      <div className="flex justify-end"><Button type="submit" variant="secondary" size="sm" className="rounded-full" loading={busy}>Create preview link</Button></div>
    </form>
    {url && <div className="flex min-w-0 gap-2"><Input value={url} readOnly aria-label="New preview link" /><CopyButton value={url} label="Copy preview link" /></div>}
    {links.length > 0 && <div className="space-y-3 border-t border-line pt-3">
      <p className="text-xs font-medium text-fg-muted">Active preview links</p>
      {links.map(link => <div key={link.id} className="space-y-2 rounded-lg border border-line p-2.5">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm text-fg">{link.name || "Preview link"}</span>
          {link.url && <CopyButton value={link.url} label={"Copy " + (link.name || "preview link")} />}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void change(async () => {
            await revokeShareInvite(projectId, link.id, "preview-tokens");
            if (link.url === url) setUrl("");
          })}>Revoke</Button>
        </div>
        <div className="flex items-center justify-between">
          <Label htmlFor={"preview-comments-" + link.id} className="text-xs">Allow comments</Label>
          <Switch id={"preview-comments-" + link.id} checked={link.allowComments === true} disabled={busy} onCheckedChange={checked => {
            void change(() => updatePreviewLink(projectId, link.id, checked));
          }} />
        </div>
      </div>)}
    </div>}
  </div>;
}

function PeopleView({
  projectId,
  access,
  loading,
  onChanged,
  onError,
}: {
  projectId: string;
  access: ShareAccess;
  loading: boolean;
  onChanged: () => void;
  onError: (error: string) => void;
}) {
  if (loading) {
    return <div className="grid place-items-center py-10 text-sm text-fg-subtle"><Loader2 className="size-5 animate-spin" /></div>;
  }

  const empty =
    !access.owner && access.collaborators.length === 0 && access.emailInvites.length === 0;

  if (empty) {
    return <EmptyState icon={<Users />} title="No one has access yet" description="Invite collaborators or generate a link to share this project." />;
  }

  return (
    <div className="flex flex-col gap-4">
      {access.owner && (
        <Person name={access.owner.name} email={access.owner.email} trailing={<span className="text-xs text-fg-subtle">Owner</span>} />
      )}
      {access.collaborators.map((c) => (
        <Person
          key={c.id}
          name={c.name}
          email={c.email}
          trailing={
            <div className="flex items-center gap-1.5">
              <ShareRoleSelect label={`Role for ${c.name}`} value={c.role} canAssignViewer={access.canAssignViewer === true}
                onValueChange={role => {
                  onError("");
                  void changeCollaboratorRole(projectId, c.id, role).then(onChanged).catch(reason => {
                    onError(reason instanceof Error ? reason.message : "Couldn't change the collaborator’s role.");
                  });
                }} />
              <Button variant="ghost" size="sm" className="text-danger-text hover:text-danger-text" onClick={() => void removeCollaborator(projectId, c.id).then(onChanged)}>Remove</Button>
            </div>
          }
        />
      ))}
      {access.emailInvites.map((inv) => (
        <Person
          key={inv.id}
          name={inv.email}
          email={`Pending · ${inv.role}`}
          trailing={<Button variant="ghost" size="sm" className="text-danger-text hover:text-danger-text" onClick={() => void revokeShareInvite(projectId, inv.id, "invites").then(onChanged)}>Revoke</Button>}
        />
      ))}
    </div>
  );
}

function Person({ name, email, trailing }: { name: string; email: string; trailing: React.ReactNode }) {
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-3")}>
      <Avatar name={name} size="sm" className="shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium text-fg">{name}</span>
        <span className="truncate text-xs text-fg-subtle">{email}</span>
      </div>
      <div className="ml-11 w-full shrink-0 sm:ml-auto sm:w-auto">{trailing}</div>
    </div>
  );
}
