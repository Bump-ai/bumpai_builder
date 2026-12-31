"use client";

import * as React from "react";
import { Lock, Users } from "lucide-react";
import type { Folder } from "@/types";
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
import { cn } from "@/lib/utils";

type Visibility = "workspace" | "personal";

function VisibilityChoice({ value, onChange }: { value: Visibility; onChange: (v: Visibility) => void }) {
  const options: { value: Visibility; label: string; icon: React.ReactNode; hint: string }[] = [
    { value: "workspace", label: "Workspace", icon: <Users className="size-4" />, hint: "Visible to members" },
    { value: "personal", label: "Personal", icon: <Lock className="size-4" />, hint: "Only you" },
  ];
  return (
    <div className="grid grid-cols-2 gap-2">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => onChange(opt.value)}
          className={cn(
            "flex flex-col items-start gap-1 rounded-md border bg-surface-2 p-3 text-left transition-colors",
            value === opt.value ? "border-brand" : "border-line-strong hover:border-line-strong hover:bg-surface-3",
          )}
        >
          <span className="flex items-center gap-2 text-sm font-medium text-fg">
            {opt.icon}
            {opt.label}
          </span>
          <span className="text-xs text-fg-subtle">{opt.hint}</span>
        </button>
      ))}
    </div>
  );
}

function useFolderForm(existingNames: string[], initialName = "", initialVisibility: Visibility = "workspace") {
  const [name, setName] = React.useState(initialName);
  const [visibility, setVisibility] = React.useState<Visibility>(initialVisibility);
  const trimmed = name.trim();

  let error: string | null = null;
  if (trimmed.length > 50) error = "Folder name must be 50 characters or fewer.";
  else if (trimmed && existingNames.map((n) => n.toLowerCase()).includes(trimmed.toLowerCase()))
    error = "A folder with this name already exists.";

  return { name, setName, visibility, setVisibility, trimmed, error, valid: Boolean(trimmed) && !error };
}

export function CreateFolderModal({
  open,
  onOpenChange,
  existingNames,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  existingNames: string[];
  onCreate: (name: string, visibility: Visibility) => Promise<void>;
}) {
  const form = useFolderForm(existingNames);
  const [saving, setSaving] = React.useState(false);
  const submit = async () => {
    if (!form.valid || saving) return;
    setSaving(true);
    try {
      await onCreate(form.trimmed, form.visibility);
      onOpenChange(false);
    } catch {
      setSaving(false);
    }
  };

  // Reset when opened.
  React.useEffect(() => {
    if (open) {
      form.setName("");
      form.setVisibility("workspace");
      setSaving(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New folder</DialogTitle>
          <DialogDescription>Group related apps together.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="folder-name">Folder name</Label>
            <Input
              id="folder-name"
              autoFocus
              value={form.name}
              onChange={(e) => form.setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && form.valid) {
                  void submit();
                }
              }}
              aria-invalid={form.error ? true : undefined}
              placeholder="e.g. Marketing sites"
            />
            {form.error && <p className="text-xs text-danger-text">{form.error}</p>}
          </div>
          <div className="flex flex-col gap-2">
            <Label>Visibility</Label>
            <VisibilityChoice value={form.visibility} onChange={form.setVisibility} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!form.valid || saving}
            loading={saving}
            onClick={() => void submit()}
          >
            Create folder
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function EditFolderModal({
  open,
  onOpenChange,
  folder,
  existingNames,
  onSave,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  folder: Folder | null;
  existingNames: string[];
  onSave: (name: string, visibility: Visibility) => Promise<void>;
}) {
  const form = useFolderForm(
    existingNames,
    folder?.name ?? "",
    folder?.isPersonal ? "personal" : "workspace",
  );
  const [saving, setSaving] = React.useState(false);
  const submit = async () => {
    if (!form.valid || saving) return;
    setSaving(true);
    try {
      await onSave(form.trimmed, form.visibility);
      onOpenChange(false);
    } catch {
      setSaving(false);
    }
  };

  React.useEffect(() => {
    if (open && folder) {
      form.setName(folder.name);
      form.setVisibility(folder.isPersonal ? "personal" : "workspace");
      setSaving(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, folder]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit folder</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="edit-folder-name">Folder name</Label>
            <Input
              id="edit-folder-name"
              autoFocus
              value={form.name}
              onChange={(e) => form.setName(e.target.value)}
              aria-invalid={form.error ? true : undefined}
            />
            {form.error && <p className="text-xs text-danger-text">{form.error}</p>}
          </div>
          <div className="flex flex-col gap-2">
            <Label>Visibility</Label>
            <VisibilityChoice value={form.visibility} onChange={form.setVisibility} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!form.valid || saving}
            loading={saving}
            onClick={() => void submit()}
          >
            Save changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
