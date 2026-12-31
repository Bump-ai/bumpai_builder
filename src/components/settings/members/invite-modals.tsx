"use client";

import * as React from "react";
import { Check, Copy, Link2 } from "lucide-react";
import type { MemberRecord, WorkspaceRole } from "@/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/lib/toast";
import { createInviteLink, inviteMember } from "@/lib/api/workspaces";

const INVITE_ROLES: WorkspaceRole[] = ["admin", "editor", "viewer"];
// Link invites cannot grant admin (docs/components/settings-components.md).
const LINK_ROLES: WorkspaceRole[] = ["editor", "viewer"];

export function InviteMemberModal({
  open,
  onOpenChange,
  workspaceId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  workspaceId: string | null;
  onCreated?: (record: MemberRecord | null) => void;
}) {
  const [email, setEmail] = React.useState("");
  const [role, setRole] = React.useState<WorkspaceRole>("editor");
  const [sending, setSending] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setEmail("");
      setRole("editor");
    }
  }, [open]);

  const valid = /.+@.+\..+/.test(email.trim());

  const send = async () => {
    if (!valid || sending) return;
    setSending(true);
    try {
      if (!workspaceId) throw new Error("Select a workspace before inviting members.");
      const invitation = await inviteMember(workspaceId, email.trim(), role);
      onCreated?.(invitation);
      toast({
        title: "Invitation submitted",
        description: `Email accepted for delivery to ${email.trim()}.`,
        variant: "success",
      });
      onOpenChange(false);
    } catch (error) {
      toast({
        title: "Couldn't send the invitation",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite members</DialogTitle>
          <DialogDescription>Invite someone to this workspace by email.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="invite-email">Email address</Label>
            <Input
              id="invite-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              autoFocus
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label>Role</Label>
            <Select value={role} onValueChange={(v) => setRole(v as WorkspaceRole)}>
              <SelectTrigger className="capitalize"><SelectValue /></SelectTrigger>
              <SelectContent>
                {INVITE_ROLES.map((r) => (
                  <SelectItem key={r} value={r} className="capitalize">{r}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={send} disabled={!valid || sending} loading={sending}>Send invitation</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function InviteLinkModal({
  open,
  onOpenChange,
  workspaceId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  workspaceId: string | null;
  onCreated?: (record: MemberRecord | null) => void;
}) {
  const [role, setRole] = React.useState<WorkspaceRole>("editor");
  const [link, setLink] = React.useState<string | null>(null);
  const [generating, setGenerating] = React.useState(false);
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setRole("editor");
      setLink(null);
      setCopied(false);
    }
  }, [open]);

  const generate = async () => {
    if (!workspaceId) {
      toast({ title: "Invite links require a connected backend", variant: "destructive" });
      return;
    }
    setGenerating(true);
    try {
      const res = await createInviteLink(workspaceId, role);
      if (res?.url) {
        setLink(res.url);
        onCreated?.(res.invite);
      }
      else toast({ title: "Invite links require a connected backend", variant: "destructive" });
    } finally {
      setGenerating(false);
    }
  };

  const copy = () => {
    if (!link) return;
    void navigator.clipboard.writeText(link);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite via link</DialogTitle>
          <DialogDescription>Anyone with the link can join this workspace with the selected role.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label>Role</Label>
            <Select value={role} onValueChange={(v) => setRole(v as WorkspaceRole)}>
              <SelectTrigger className="capitalize"><SelectValue /></SelectTrigger>
              <SelectContent>
                {LINK_ROLES.map((r) => (
                  <SelectItem key={r} value={r} className="capitalize">{r}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {link && (
            <div className="flex items-center gap-2">
              <Input value={link} readOnly className="font-mono text-xs" />
              <Button variant="secondary" size="icon" onClick={copy} aria-label="Copy link">
                {copied ? <Check /> : <Copy />}
              </Button>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Close</Button>
          <Button onClick={generate} loading={generating}>
            <Link2 />
            Generate link
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
