"use client";

import * as React from "react";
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
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

const ROLE_OPTIONS: { value: WorkspaceRole; label: string; description: string }[] = [
  { value: "admin", label: "Admin", description: "Manage members, settings, and projects." },
  { value: "editor", label: "Editor", description: "Create and edit projects." },
  { value: "viewer", label: "Viewer", description: "View projects without editing." },
];

export function ChangeRoleModal({
  member,
  onOpenChange,
  onSave,
}: {
  member: MemberRecord | null;
  onOpenChange: (v: boolean) => void;
  onSave: (role: WorkspaceRole) => Promise<void>;
}) {
  const [role, setRole] = React.useState<WorkspaceRole>("editor");
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (member) {
      setRole(member.role === "owner" ? "admin" : member.role);
      setSaving(false);
    }
  }, [member]);

  return (
    <Dialog open={member !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change role</DialogTitle>
          <DialogDescription>Update the role for {member?.name}.</DialogDescription>
        </DialogHeader>
        <RadioGroup value={role} onValueChange={(v) => setRole(v as WorkspaceRole)} className="gap-2">
          {ROLE_OPTIONS.map((opt) => (
            <label
              key={opt.value}
              className="flex cursor-pointer items-start gap-3 rounded-md border border-line bg-surface-2 p-3 transition-colors hover:border-line-strong has-[:checked]:border-brand"
            >
              <RadioGroupItem value={opt.value} className="mt-0.5" />
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-medium text-fg">{opt.label}</span>
                <span className="text-xs text-fg-muted">{opt.description}</span>
              </span>
            </label>
          ))}
        </RadioGroup>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={member?.role === role || saving}
            loading={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onSave(role);
              } catch {
                setSaving(false);
              }
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CreditLimitModal({
  member,
  onOpenChange,
  onSave,
}: {
  member: MemberRecord | null;
  onOpenChange: (v: boolean) => void;
  onSave: (limit: number | null) => Promise<void>;
}) {
  const [value, setValue] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (member) {
      setValue(member.creditLimit != null ? String(member.creditLimit) : "");
      setSaving(false);
    }
  }, [member]);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onSave(value.trim() === "" ? null : Number(value));
    } catch {
      setSaving(false);
    }
  };

  return (
    <Dialog open={member !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Set credit limit</DialogTitle>
          <DialogDescription>Cap monthly credits for {member?.name}. Leave blank for unlimited.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor="credit-limit">Credit limit</Label>
          <Input
            id="credit-limit"
            type="number"
            min={0}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void save()}
            placeholder="Unlimited"
            autoFocus
          />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => void save()} loading={saving} disabled={saving}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
