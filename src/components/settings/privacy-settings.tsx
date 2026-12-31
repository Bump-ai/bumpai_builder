"use client";

import * as React from "react";
import { Info, Loader2 } from "lucide-react";
import type { WorkspacePrivacySettings } from "@/types";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SettingsSection } from "./settings-primitives";
import { useWorkspace } from "@/contexts/workspace-context";
import { toast } from "@/lib/toast";
import { getPrivacySettings, updatePrivacySetting } from "@/lib/api/workspaces";

const DEFAULTS: WorkspacePrivacySettings = {
  projectAccess: "workspace",
  allowInviteLinks: false,
  allowPublicPreviewLinks: false,
  publishAccess: "owner",
  dataCollection: true,
};

/** Privacy & Security controls — each saves immediately on change (docs §5.17). */
export function PrivacySettings() {
  const { activeWorkspace, activeWorkspaceId } = useWorkspace();
  const [settings, setSettings] = React.useState<WorkspacePrivacySettings>(DEFAULTS);
  const [savingKey, setSavingKey] = React.useState<keyof WorkspacePrivacySettings | null>(null);

  const canEdit = !activeWorkspace || ["owner", "admin"].includes(activeWorkspace.role);

  React.useEffect(() => {
    if (!activeWorkspaceId) return;
    void getPrivacySettings(activeWorkspaceId).then((s) => s && setSettings(s));
  }, [activeWorkspaceId]);

  const update = async <K extends keyof WorkspacePrivacySettings>(key: K, value: WorkspacePrivacySettings[K]) => {
    const previous = settings[key];
    setSettings((s) => ({ ...s, [key]: value }));
    setSavingKey(key);
    try {
      if (activeWorkspaceId) await updatePrivacySetting(activeWorkspaceId, key, value);
    } catch {
      setSettings((s) => ({ ...s, [key]: previous }));
      toast({ title: "Couldn't save that setting", variant: "destructive" });
    } finally {
      setSavingKey(null);
    }
  };

  const rows: {
    key: keyof WorkspacePrivacySettings;
    label: string;
    description: string;
    control: React.ReactNode;
  }[] = [
    {
      key: "projectAccess",
      label: "Project access",
      description: "Who can access projects in this workspace.",
      control: (
        <Select value={settings.projectAccess} onValueChange={(v) => update("projectAccess", v as WorkspacePrivacySettings["projectAccess"])} disabled={!canEdit || savingKey === "projectAccess"}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="workspace">All members</SelectItem>
            <SelectItem value="invited">Invited only</SelectItem>
          </SelectContent>
        </Select>
      ),
    },
    {
      key: "allowInviteLinks",
      label: "Invite links",
      description: "Allow members to invite others with a shareable link.",
      control: <Switch checked={settings.allowInviteLinks} onCheckedChange={(v) => update("allowInviteLinks", v)} disabled={!canEdit || savingKey === "allowInviteLinks"} aria-label="Invite links" />,
    },
    {
      key: "allowPublicPreviewLinks",
      label: "Public preview links",
      description: "Allow generating preview links that don't require login.",
      control: <Switch checked={settings.allowPublicPreviewLinks} onCheckedChange={(v) => update("allowPublicPreviewLinks", v)} disabled={!canEdit || savingKey === "allowPublicPreviewLinks"} aria-label="Public preview links" />,
    },
    {
      key: "publishAccess",
      label: "Publish access",
      description: "The minimum role required to publish projects.",
      control: (
        <Select value={settings.publishAccess} onValueChange={(v) => update("publishAccess", v as WorkspacePrivacySettings["publishAccess"])} disabled={!canEdit || savingKey === "publishAccess"}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="owner">Owner</SelectItem>
            <SelectItem value="admin">Admin</SelectItem>
            <SelectItem value="editor">Editor</SelectItem>
          </SelectContent>
        </Select>
      ),
    },
    {
      key: "dataCollection",
      label: "Data collection",
      description: "Help improve Bump AI by sharing anonymous usage data.",
      control: <Switch checked={settings.dataCollection} onCheckedChange={(v) => update("dataCollection", v)} disabled={!canEdit || savingKey === "dataCollection"} aria-label="Data collection" />,
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      {!canEdit && (
        <div className="flex items-center gap-2.5 rounded-lg border border-line bg-surface-2 px-4 py-3 text-sm text-fg-muted">
          <Info className="size-4 shrink-0 text-fg-subtle" />
          Only workspace owners and admins can change these settings.
        </div>
      )}
      <SettingsSection>
        <div className="divide-y divide-line">
          {rows.map((row) => (
            <div key={row.key} className="flex items-start justify-between gap-4 py-4 first:pt-0 last:pb-0">
              <div className="flex flex-col gap-0.5">
                <p className="text-sm font-medium text-fg">{row.label}</p>
                <p className="text-sm leading-relaxed text-fg-muted">{row.description}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {savingKey === row.key && <Loader2 className="size-4 animate-spin text-fg-subtle" />}
                {row.control}
              </div>
            </div>
          ))}
        </div>
      </SettingsSection>
    </div>
  );
}
