"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { createWorkspace } from "@/lib/api/workspaces";
import { useWorkspace } from "@/contexts/workspace-context";
import { toast } from "@/lib/toast";

/** Create workspace (docs/pages/web-app/workspaces-new.md). */
export function CreateWorkspaceForm() {
  const router = useRouter();
  const { setActiveWorkspaceId, refresh } = useWorkspace();
  const [name, setName] = React.useState("");
  const [loading, setLoading] = React.useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    if (!name.trim()) {
      toast({ title: "Name required", description: "Please enter a name for your workspace.", variant: "destructive" });
      return;
    }
    setLoading(true);
    try {
      const created = await createWorkspace(name.trim());
      if (created) {
        toast({ title: "Workspace Created", variant: "success" });
        setActiveWorkspaceId(created.id);
        await refresh();
        router.push("/settings/workspace");
      } else {
        toast({ title: "Not available yet", description: "Connect the Bump AI backend to create workspaces." });
      }
    } catch {
      toast({ title: "Creation Failed", description: "Something went wrong. Please try again.", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-md flex-col px-4 pb-16 pt-10 sm:px-6 sm:pt-16">
      <div className="rounded-xl border border-line bg-surface-1 p-6 shadow-card sm:p-8">
        <div className="mb-6 flex items-center gap-2">
          <Button variant="ghost" size="icon-sm" aria-label="Back" onClick={() => router.back()}>
            <ArrowLeft />
          </Button>
          <h1 className="text-lg font-semibold text-fg">Create New Workspace</h1>
        </div>

        <form onSubmit={onSubmit} className="flex flex-col gap-5">
          <p className="text-sm leading-relaxed text-fg-muted">
            Workspaces are shared environments where you can organize projects and collaborate with your team.
          </p>

          <div className="flex flex-col gap-2">
            <Label htmlFor="ws-name">Workspace Name</Label>
            <div className="flex items-center rounded-md border border-line-strong bg-surface-2 transition-[border-color,box-shadow] focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/25">
              <Building2 className="ml-3 size-4 shrink-0 text-fg-subtle" aria-hidden />
              <input
                id="ws-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Acme Corp"
                autoFocus
                disabled={loading}
                className="h-9 min-w-0 flex-1 bg-transparent px-3 text-sm text-fg outline-none placeholder:text-fg-subtle"
              />
            </div>
          </div>

          <div className="flex gap-3">
            <Button type="button" variant="outline" className="flex-1" onClick={() => router.back()} disabled={loading}>
              Cancel
            </Button>
            <Button type="submit" className="flex-1" disabled={loading || !name.trim()} loading={loading}>
              {loading ? "Creating..." : "Create Workspace"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
