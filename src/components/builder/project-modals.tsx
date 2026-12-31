"use client";

import * as React from "react";
import type { ProjectSettings } from "@/types";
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
import { getProjectSettings } from "@/lib/api/projects";
import { longDate } from "@/lib/format";

export function RenameProjectModal({
  open,
  onOpenChange,
  currentName,
  onRename,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  currentName: string;
  onRename: (name: string) => void;
}) {
  const [name, setName] = React.useState(currentName);
  React.useEffect(() => {
    if (open) setName(currentName);
  }, [open, currentName]);

  const valid = name.trim().length > 0 && name.trim() !== currentName;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename project</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor="rename">Project name</Label>
          <Input
            id="rename"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter" && valid) {
                onRename(name.trim());
                onOpenChange(false);
              }
            }}
          />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={!valid}
            onClick={() => {
              onRename(name.trim());
              onOpenChange(false);
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
      <span className="text-sm text-fg-muted">{label}</span>
      <span className="text-right text-sm font-medium text-fg">{value || "—"}</span>
    </div>
  );
}

/** Project details (client_requirements §5.4): name, owner, modified, created, description. */
export function ProjectDetailsModal({
  open,
  onOpenChange,
  projectId,
  fallbackName,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  projectId: string;
  fallbackName: string;
}) {
  const [settings, setSettings] = React.useState<ProjectSettings | null>(null);

  React.useEffect(() => {
    if (open) void getProjectSettings(projectId).then(setSettings);
  }, [open, projectId]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Details</DialogTitle>
          <DialogDescription>Project information.</DialogDescription>
        </DialogHeader>
        <div className="divide-y divide-line">
          <DetailRow label="Name" value={settings?.name ?? fallbackName} />
          <DetailRow label="Owner" value={settings?.ownerName} />
          <DetailRow label="Modified" value={settings?.updatedAt ? longDate(settings.updatedAt) : null} />
          <DetailRow label="Created" value={settings?.createdAt ? longDate(settings.createdAt) : null} />
          <DetailRow label="Description" value={settings?.description} />
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
