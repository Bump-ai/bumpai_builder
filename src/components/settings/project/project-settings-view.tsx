"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, ExternalLink } from "lucide-react";
import type { MemberRecord, ProjectSettings, Workspace } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SettingsSection } from "@/components/settings/settings-primitives";
import { useWorkspace } from "@/contexts/workspace-context";
import { toast } from "@/lib/toast";
import { longDate } from "@/lib/format";
import {
  deleteProject,
  getProjectSettings,
  transferProjectOwnership,
  transferProjectToWorkspace,
  unpublishProject,
} from "@/lib/api/projects";
import { listMembers } from "@/lib/api/workspaces";

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <span className="text-sm text-fg-muted">{label}</span>
      <span className="text-right text-sm font-medium text-fg">{value || "—"}</span>
    </div>
  );
}

export function ProjectSettingsView({ projectId, onUnpublished }: { projectId: string; onUnpublished?: () => void }) {
  const router = useRouter();
  const { workspaces } = useWorkspace();
  const [settings, setSettings] = React.useState<ProjectSettings | null>();
  const [attempt, setAttempt] = React.useState(0);
  const [members, setMembers] = React.useState<MemberRecord[]>([]);
  const [copied, setCopied] = React.useState(false);
  const [transferWs, setTransferWs] = React.useState(false);
  const [transferOwner, setTransferOwner] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    void getProjectSettings(projectId).then(result => { if (active) setSettings(result); });
    return () => { active = false; };
  }, [projectId, attempt]);

  React.useEffect(() => {
    void listMembers(settings?.workspaceId ?? undefined).then(setMembers);
  }, [settings?.workspaceId]);

  const isOwner = settings?.isOwner === true;

  const copyUrl = () => {
    if (!settings?.publishedUrl) return;
    void navigator.clipboard.writeText(settings.publishedUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const unpublish = async () => {
    try {
      await unpublishProject(projectId);
      onUnpublished?.();
      toast({ title: "Project unpublished", variant: "success" });
      void getProjectSettings(projectId).then(setSettings);
    } catch (error) {
      toast({
        title: "Couldn't unpublish the project",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
    }
  };

  if (settings === undefined) return <p role="status" className="text-sm text-fg-muted">Loading project settings…</p>;
  if (settings === null) return (
    <div className="flex flex-wrap items-center gap-3">
      <p role="alert" className="text-sm text-fg-muted">Couldn’t load project settings.</p>
      <Button variant="secondary" size="sm" onClick={() => { setSettings(undefined); setAttempt(value => value + 1); }}>Try again</Button>
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      {/* Project information */}
      <SettingsSection title="Project information">
        <div className="divide-y divide-line">
          <InfoRow label="Project name" value={settings?.name} />
          <InfoRow label="Created" value={settings?.createdAt ? longDate(settings.createdAt) : null} />
          <InfoRow
            label="Owner"
            value={settings?.ownerName ? `${settings.ownerName}${settings.ownerEmail ? ` · ${settings.ownerEmail}` : ""}` : null}
          />
          <InfoRow label="Created by" value={settings?.createdByName} />
          <InfoRow label="Workspace" value={settings?.workspaceName ?? "Personal"} />
          <InfoRow label="API cost" value={settings?.apiCost != null ? `$${settings.apiCost.toFixed(2)}` : null} />
          <InfoRow
            label="Credits consumed"
            value={settings?.creditsConsumed != null ? settings.creditsConsumed.toFixed(2) : null}
          />
        </div>

        {settings?.isPublished && settings.publishedUrl && (
          <div className="mt-5 flex flex-col gap-2 rounded-md border border-line bg-surface-2 p-4">
            <span className="text-xs font-medium text-fg-subtle">Published URL</span>
            <div className="flex items-center gap-2">
              <span className="flex-1 truncate font-mono text-sm text-fg">{settings.publishedUrl}</span>
              <Button variant="ghost" size="icon-sm" onClick={copyUrl} aria-label="Copy URL">
                {copied ? <Check /> : <Copy />}
              </Button>
              <Button asChild variant="ghost" size="icon-sm" aria-label="Open published site">
                <a href={settings.publishedUrl} target="_blank" rel="noreferrer"><ExternalLink /></a>
              </Button>
              <Button variant="secondary" size="sm" onClick={unpublish}>Unpublish</Button>
            </div>
          </div>
        )}
      </SettingsSection>

      {/* Transfer */}
      {isOwner && (
        <SettingsSection title="Transfer">
          <div className="flex flex-col divide-y divide-line">
            <div className="flex items-center justify-between gap-4 py-4 first:pt-0">
              <div className="flex flex-col gap-0.5">
                <p className="text-sm font-medium text-fg">Transfer to workspace</p>
                <p className="text-sm text-fg-muted">Move this project to another workspace you belong to.</p>
              </div>
              <Button variant="secondary" size="sm" onClick={() => setTransferWs(true)}>Transfer</Button>
            </div>
            <div className="flex items-center justify-between gap-4 py-4 last:pb-0">
              <div className="flex flex-col gap-0.5">
                <p className="text-sm font-medium text-fg">Transfer ownership</p>
                <p className="text-sm text-fg-muted">Hand this project to another member.</p>
              </div>
              <Button variant="secondary" size="sm" onClick={() => setTransferOwner(true)}>Transfer</Button>
            </div>
          </div>
        </SettingsSection>
      )}

      {/* Danger zone */}
      {isOwner && (
        <SettingsSection title="Danger zone" description="Permanently delete this project and its history.">
          <Button variant="destructive" onClick={() => setDeleteOpen(true)}>Delete project</Button>
        </SettingsSection>
      )}

      <TransferSelectModal
        open={transferWs}
        onOpenChange={setTransferWs}
        title="Transfer to workspace"
        label="Destination workspace"
        placeholder="Select a workspace"
        options={workspaces.filter((w: Workspace) => w.id !== settings?.workspaceId).map((w) => ({ value: w.id, label: w.name }))}
        emptyText="No other workspaces available."
        onConfirm={async (newWorkspaceId) => {
          try {
            await transferProjectToWorkspace(projectId, newWorkspaceId);
            setTransferWs(false);
            setSettings(await getProjectSettings(projectId));
            toast({ title: "Project transferred", variant: "success" });
          } catch (error) {
            toast({
              title: "Couldn't transfer the project",
              description: error instanceof Error ? error.message : undefined,
              variant: "destructive",
            });
            throw error;
          }
        }}
      />
      <TransferSelectModal
        open={transferOwner}
        onOpenChange={setTransferOwner}
        title="Transfer ownership"
        label="New owner"
        placeholder="Select a member"
        options={members.filter((m) => !m.isCurrentUser).map((m) => ({ value: m.id, label: m.name }))}
        emptyText="No other members available."
        onConfirm={async (newOwnerId) => {
          try {
            await transferProjectOwnership(projectId, newOwnerId);
            setTransferOwner(false);
            setSettings(await getProjectSettings(projectId));
            toast({ title: "Ownership transferred", variant: "success" });
          } catch (error) {
            toast({
              title: "Couldn't transfer ownership",
              description: error instanceof Error ? error.message : undefined,
              variant: "destructive",
            });
            throw error;
          }
        }}
      />
      <DeleteProjectModal
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        projectName={settings?.name ?? ""}
        onConfirm={async () => {
          try {
            await deleteProject(projectId);
            window.dispatchEvent(new CustomEvent("projectDeleted", { detail: { id: projectId } }));
            router.push("/projects");
          } catch (error) {
            toast({
              title: "Couldn't delete the project",
              description: error instanceof Error ? error.message : undefined,
              variant: "destructive",
            });
            throw error;
          }
        }}
      />
    </div>
  );
}

function TransferSelectModal({
  open,
  onOpenChange,
  title,
  label,
  placeholder,
  options,
  emptyText,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  label: string;
  placeholder: string;
  options: { value: string; label: string }[];
  emptyText: string;
  onConfirm: (value: string) => Promise<void>;
}) {
  const [value, setValue] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  React.useEffect(() => {
    if (open) {
      setValue("");
      setSubmitting(false);
    }
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {options.length === 0 ? (
          <p className="text-sm text-fg-muted">{emptyText}</p>
        ) : (
          <div className="flex flex-col gap-2">
            <Label>{label}</Label>
            <Select value={value} onValueChange={setValue}>
              <SelectTrigger><SelectValue placeholder={placeholder} /></SelectTrigger>
              <SelectContent>
                {options.map((o) => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={!value || submitting}
            loading={submitting}
            onClick={async () => {
              setSubmitting(true);
              try {
                await onConfirm(value);
              } catch {
                setSubmitting(false);
              }
            }}
          >
            Transfer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteProjectModal({
  open,
  onOpenChange,
  projectName,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  projectName: string;
  onConfirm: () => Promise<void>;
}) {
  const [typed, setTyped] = React.useState("");
  const [deleting, setDeleting] = React.useState(false);
  React.useEffect(() => {
    if (open) setTyped("");
  }, [open]);

  const canDelete = projectName ? typed === projectName : typed.trim().length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete this project?</DialogTitle>
          <DialogDescription>
            This permanently removes the project and its history. This action cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor="confirm-name">
            Type {projectName ? <span className="font-semibold text-fg">{projectName}</span> : "the project name"} to confirm
          </Label>
          <Input id="confirm-name" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant="destructive"
            disabled={!canDelete || deleting}
            loading={deleting}
            onClick={async () => {
              setDeleting(true);
              try {
                await onConfirm();
              } catch {
                setDeleting(false);
              }
            }}
          >
            Delete project
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
