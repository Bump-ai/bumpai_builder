"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, Upload } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SettingsSection, SettingsFooter } from "./settings-primitives";
import { AvailabilityIndicator } from "./availability-indicator";
import { useWorkspace } from "@/contexts/workspace-context";
import { useAvailability } from "@/hooks/use-availability";
import { toast } from "@/lib/toast";
import {
  checkHandleAvailable,
  leaveWorkspace,
  uploadWorkspaceAvatar,
  updateWorkspace,
  updateWorkspaceVisibility,
} from "@/lib/api/workspaces";

const HANDLE_RE = /^[a-z0-9-]+$/;
function validateHandle(v: string): string | null {
  if (v.length < 3 || v.length > 30) return "Handle must be 3–30 characters.";
  if (!HANDLE_RE.test(v)) return "Use only lowercase letters, numbers, and hyphens.";
  return null;
}

export function WorkspaceForm() {
  const router = useRouter();
  const { activeWorkspace, refresh } = useWorkspace();

  const [name, setName] = React.useState("");
  const [handle, setHandle] = React.useState("");
  const [creditLimit, setCreditLimit] = React.useState("");
  const [isPublic, setIsPublic] = React.useState(false);
  const [avatarPreview, setAvatarPreview] = React.useState<string | null>(null);
  const [avatarFile, setAvatarFile] = React.useState<File | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [leaveOpen, setLeaveOpen] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  const original = React.useMemo(
    () => ({
      name: activeWorkspace?.name ?? "",
      handle: activeWorkspace?.handle ?? "",
      isPublic: activeWorkspace?.visibility === "public",
      creditLimit: activeWorkspace?.creditLimit != null ? String(activeWorkspace.creditLimit) : "",
    }),
    [activeWorkspace],
  );

  React.useEffect(() => {
    setName(original.name);
    setHandle(original.handle);
    setIsPublic(original.isPublic);
    setCreditLimit(original.creditLimit);
    setAvatarPreview(null);
    setAvatarFile(null);
  }, [original]);

  const availability = useAvailability({
    value: handle,
    original: original.handle,
    validate: validateHandle,
    check: (v) => checkHandleAvailable(v).then((r) => r.available),
  });

  const hasChanges =
    name.trim() !== original.name ||
    handle.trim() !== original.handle ||
    isPublic !== original.isPublic ||
    creditLimit !== original.creditLimit ||
    avatarFile !== null;
  const canManage = Boolean(activeWorkspace && ["owner", "admin"].includes(activeWorkspace.role));
  const canSave = canManage && hasChanges && name.trim().length > 0 && !availability.blocksSave && !saving;

  const onPickAvatar = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast({ title: "Avatar must be 2MB or smaller", variant: "destructive" });
      return;
    }
    setAvatarFile(file);
    const reader = new FileReader();
    reader.onload = () => setAvatarPreview(String(reader.result));
    reader.readAsDataURL(file);
  };

  const save = async () => {
    if (!canSave || !activeWorkspace) {
      if (!activeWorkspace) toast({ title: "No workspace to save", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      await updateWorkspace(activeWorkspace.id, {
        name: name.trim(),
        handle: handle.trim(),
        sharedCreditLimit: creditLimit ? Number(creditLimit) : null,
      });
      await updateWorkspaceVisibility(activeWorkspace.id, isPublic ? "public" : "private");
      if (avatarFile) await uploadWorkspaceAvatar(activeWorkspace.id, avatarFile);
      await refresh();
      toast({ title: "Workspace updated", variant: "success" });
    } catch {
      toast({ title: "Couldn't save your changes", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const confirmLeave = async () => {
    if (activeWorkspace) await leaveWorkspace(activeWorkspace.id);
    setLeaveOpen(false);
    router.push("/dashboard");
  };

  return (
    <div className="flex flex-col gap-6">
      <SettingsSection>
        <div className="flex flex-col gap-5">
          {/* Avatar */}
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={!canManage}
              aria-label="Change workspace avatar"
              className="group relative shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed"
            >
              <Avatar name={name || "Workspace"} src={avatarPreview ?? activeWorkspace?.avatar} size="xl" />
              {canManage && (
                <span className="absolute inset-0 grid place-items-center rounded-full bg-black/0 text-white opacity-0 transition-[background-color,opacity] group-hover:bg-black/45 group-hover:opacity-100 group-focus-visible:bg-black/45 group-focus-visible:opacity-100">
                  <Upload className="size-4" aria-hidden />
                </span>
              )}
            </button>
            <div className="flex flex-col gap-1.5">
              <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()} disabled={!canManage}>
                <Upload />
                Change avatar
              </Button>
              <p className="text-xs text-fg-subtle">PNG or JPG, up to 2MB.</p>
              <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onPickAvatar} disabled={!canManage} />
            </div>
          </div>

          <div className="flex max-w-md flex-col gap-2">
            <Label htmlFor="ws-name">Workspace name</Label>
            <Input id="ws-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Studio" disabled={!canManage} />
          </div>

          <div className="flex max-w-md flex-col gap-2">
            <Label htmlFor="ws-handle">Handle</Label>
            <div className="relative flex items-center">
              <Input
                id="ws-handle"
                value={handle}
                onChange={(e) => setHandle(e.target.value.toLowerCase())}
                aria-invalid={availability.status === "invalid" || availability.status === "taken" ? true : undefined}
                className="pr-9"
                placeholder="acme"
                disabled={!canManage}
              />
              <span className="absolute right-3">
                <AvailabilityIndicator status={availability.status} />
              </span>
            </div>
            {availability.error ? (
              <p className="text-xs text-danger-text">{availability.error}</p>
            ) : (
              handle.trim() && (
                <p className="text-xs text-fg-subtle">
                  /w/{handle.trim()}
                </p>
              )
            )}
          </div>

          <div className="flex max-w-md flex-col gap-2">
            <Label htmlFor="ws-credit">Shared credit limit</Label>
            <Input
              id="ws-credit"
              type="number"
              min={0}
              value={creditLimit}
              onChange={(e) => setCreditLimit(e.target.value)}
              placeholder="Unlimited"
              disabled={!canManage}
            />
            <p className="text-xs text-fg-subtle">Leave blank for no shared limit.</p>
          </div>

          {/* Visibility — Save follows this (client_requirements §5.14) */}
          <div className="flex max-w-md items-start justify-between gap-4 border-t border-line pt-5">
            <div className="flex flex-col gap-0.5">
              <span className="flex items-center gap-2 text-sm font-medium text-fg">
                {isPublic ? <Eye className="size-4 text-fg-subtle" /> : <EyeOff className="size-4 text-fg-subtle" />}
                Workspace visibility
              </span>
              <p className="text-sm text-fg-muted">
                {isPublic ? "Your workspace profile is public." : "Your workspace profile is private."}
              </p>
            </div>
            <Switch checked={isPublic} onCheckedChange={setIsPublic} aria-label="Workspace visibility" disabled={!canManage} />
          </div>
        </div>

        <SettingsFooter>
          <Button onClick={save} disabled={!canSave} loading={saving}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </SettingsFooter>
      </SettingsSection>

      <SettingsSection title="Danger zone" description="Leave this workspace.">
        <Button variant="destructive" onClick={() => setLeaveOpen(true)}>
          Leave workspace
        </Button>
      </SettingsSection>

      <ConfirmDialog
        open={leaveOpen}
        onOpenChange={setLeaveOpen}
        title="Leave this workspace?"
        description="You'll lose access to its projects and members. If you own it, transfer ownership first."
        confirmText="Leave workspace"
        icon="alert"
        onConfirm={confirmLeave}
      />
    </div>
  );
}
