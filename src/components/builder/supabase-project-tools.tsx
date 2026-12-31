"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { updateSupabaseAuthSettings } from "@/lib/api/supabase";
import { getSupabaseDataSchema } from "@/lib/api/supabase-data";
import type { SupabaseProjectState } from "@/types/supabase";
import type { SupabaseDataSchema } from "@/types/supabase-data";
import { MorePanel } from "./builder-more-panels";
import { CapabilityEnable } from "./capability-enable";
import { AuthSettings, authSettingValues } from "./authentication/connected-auth-settings";
import { SupabaseUsers } from "./authentication/supabase-users";
import { DatabaseTableCard } from "./data/database-table-card";
import { DataSchemaTable } from "./data/data-tables";
import { WorkloadPanel } from "./data/workload-panel";

type Props = {
  projectId: string;
  state: SupabaseProjectState;
  generationDisabledReason: string | null;
  onBuild: (prompt: string) => void;
  onRefresh: () => void;
  onStateChange: (state: SupabaseProjectState) => void;
};

export function SupabaseProjectTools({ view, ...props }: Props & { view: "data" | "auth" }) {
  return view === "data" ? <ConnectedDatabase {...props} /> : <ConnectedUsers {...props} />;
}

function ConnectedDatabase({ projectId, state, onBuild, generationDisabledReason }: Props) {
  const [schema, setSchema] = useState<SupabaseDataSchema>();
  const [selected, setSelected] = useState("");
  const [workload, setWorkload] = useState<"functions" | "jobs">();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    setSchema(undefined);
    void getSupabaseDataSchema(projectId).then(
      value => { if (active) setSchema(value); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [projectId, revision]);

  const table = schema?.tables.find(item => item.name === selected);
  if (workload && state.canManage) {
    return <MorePanel title={workload === "functions" ? "Functions" : "Jobs"}
      description="Manage the server and scheduled work for this app."
      action={<Button size="sm" variant="secondary" onClick={() => setWorkload(undefined)}><ArrowLeft /> Database</Button>}>
      <WorkloadPanel key={workload} base={`/api/projects/${projectId}/database`} kind={workload}
        canManage={state.canManage && state.workspaceEnabled !== false}
        disabledReason={state.workspaceEnabled === false ? "Supabase is paused for this workspace." : generationDisabledReason}
        onAsk={() => onBuild(workload === "jobs"
          ? "Set up the scheduled work this app needs with Bump Jobs and the linked Supabase project."
          : "Implement the server-side actions this app needs with Bump Functions and scoped access to the linked Supabase project.")} />
    </MorePanel>;
  }
  return <MorePanel title="Database"
    description={<>Tables stored in <strong className="font-semibold text-fg">Supabase</strong>
      {state.connection?.projectName && <> · {state.connection.projectName}</>}</>}
    action={<div className="flex flex-wrap gap-2">
      {state.canManage && <>
        <Button size="sm" variant="secondary" onClick={() => setWorkload("functions")}>Functions</Button>
        <Button size="sm" variant="secondary" onClick={() => setWorkload("jobs")}>Jobs</Button>
      </>}
      <Button size="sm" variant="secondary" disabled={!schema && !failed} onClick={() => setRevision(value => value + 1)}>
        <RefreshCw /> Refresh
      </Button>
    </div>}>
    {failed ? <p role="alert" className="text-sm text-danger-text">Couldn’t load app tables. Check your connection under Connectors and try again.</p>
      : !schema ? <p role="status" className="text-sm text-fg-muted">Loading tables…</p>
      : table ? <>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={() => setSelected("")}><ArrowLeft /> Database</Button>
          <span className="text-sm text-fg-muted">/ {table.name}</span>
        </div>
        <DataSchemaTable table={table} />
      </> : schema.tables.length ? <div className="grid gap-2 sm:grid-cols-2">
        {schema.tables.map(item => <DatabaseTableCard key={item.name} name={item.name}
          detail={item.columns.length + " columns · " + (item.policyStatus === "verified" ? "Access verified" : "Review access")}
          onOpen={() => setSelected(item.name)} />)}
      </div> : <p className="rounded-xl border border-line p-6 text-sm text-fg-muted">No application tables yet. Ask Bump what your app should save.</p>}
  </MorePanel>;
}

function ConnectedUsers({ projectId, state, generationDisabledReason, onBuild, onRefresh, onStateChange }: Props) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draft, setDraft] = useState(() => authSettingValues(state.auth));
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const paused = state.workspaceEnabled === false;
  const disabled = !state.canManage ? "Only project owners and workspace admins can enable user accounts."
    : paused ? "Your workspace has paused new setup and management changes."
    : state.status !== "connected" ? "Check the connection under Connectors before enabling user accounts."
    : generationDisabledReason;

  if (state.appAuth.status === "not_installed" || state.appAuth.status === "needs_rebuild") {
    return <CapabilityEnable capability="auth" disabledReason={disabled}
      onEnable={() => onBuild("Enable user accounts for this project.")}>
      {state.appAuth.status === "needs_rebuild" && <p className="text-sm text-fg-muted">Update the app’s sign-in integration to use the current connection.</p>}
    </CapabilityEnable>;
  }
  return <MorePanel title="Users" description="Manage users and view signups over time."
    action={state.appAuth.status === "unknown"
      ? <Button size="sm" variant="secondary" onClick={onRefresh}><RefreshCw /> Refresh</Button>
      : <Button size="sm" variant="secondary" disabled={!state.auth || !state.canManage}
        onClick={() => { setDraft(authSettingValues(state.auth)); setFailed(false); setSettingsOpen(true); }}>Settings</Button>}>
    {state.appAuth.status === "unknown" ? <p role="alert" className="text-sm text-fg-muted">Couldn’t verify whether this build includes user accounts. Refresh to try again.</p>
      : <>
        {paused ? <p className="text-sm text-fg-muted">Your workspace has paused user management changes.</p>
          : <SupabaseUsers projectId={projectId} state={state} />}
        <Dialog open={settingsOpen} onOpenChange={open => { if (!saving) setSettingsOpen(open); }}>
          <DialogContent className="max-h-[85dvh] overflow-auto">
            <DialogTitle>Settings</DialogTitle>
            <DialogDescription>Manage how people access your app.</DialogDescription>
            <AuthSettings state={state} draft={draft} disabled={paused || saving} saving={saving}
              onDraftChange={(key, checked) => setDraft(value => ({ ...value, [key]: checked }))}
              onSave={async changes => {
                setSaving(true);
                setFailed(false);
                try {
                  onStateChange(await updateSupabaseAuthSettings(projectId, changes));
                  return true;
                } catch {
                  setFailed(true);
                  return false;
                } finally {
                  setSaving(false);
                }
              }} />
            {failed && <p role="alert" className="text-sm text-danger-text">Couldn’t save sign-in settings. Try again.</p>}
          </DialogContent>
        </Dialog>
      </>}
  </MorePanel>;
}
