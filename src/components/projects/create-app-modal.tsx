"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/lib/toast";
import { createProject } from "@/lib/api/projects";
import { generateProjectName } from "@/lib/nameGenerator";
import { useWorkspace } from "@/contexts/workspace-context";

/**
 * Create a new app by name (docs: "Create New App"). On success it opens the
 * builder; the documented random name is offered as a default.
 */
export function CreateAppModal({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const router = useRouter();
  const { activeWorkspaceId } = useWorkspace();
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [creating, setCreating] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setName(generateProjectName());
      setDescription("");
    }
  }, [open]);

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    try {
      const project = await createProject({ name: trimmed, description, workspaceId: activeWorkspaceId ?? undefined });
      if (!project?.id) {
        toast({
          title: "Couldn't create the app",
          description: "Connect the Bump AI backend to build and open apps.",
          variant: "destructive",
        });
        setCreating(false);
        return;
      }
      onOpenChange(false);
      router.push(`/projects/${project.id}/builder`);
    } catch {
      toast({ title: "Failed to create project", variant: "destructive" });
      setCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create new app</DialogTitle>
          <DialogDescription>Name your app — you can refine it in the builder.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="app-name">App name</Label>
            <Input id="app-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="app-desc">Description (optional)</Label>
            <Textarea
              id="app-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe what you want to build…"
              className="min-h-20 resize-none"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!name.trim() || creating} loading={creating}>
            Create app
            {!creating && <ArrowRight />}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
