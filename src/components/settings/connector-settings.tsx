"use client";

import { ConnectorAdministration } from './connector-administration';
import { useEffect, useState } from "react";
import Link from "next/link";
import { Database, Network } from "lucide-react";
import { SearchConsoleConnection, SearchConsoleIcon } from "@/components/builder/connectors/search-console-connection";
import { StripeConnectorDetails, StripeIcon } from '@/components/builder/connectors/stripe-connection';
import { SupabaseIcon } from "@/components/builder/connectors/supabase-icon";
import { ResendConnection, ResendIcon } from '@/components/builder/connectors/resend-connection';
import { GitHubApiConnection } from '@/components/builder/connectors/github-api-connection';
import { GitHubIcon } from '@/components/builder/connectors/github-git-settings';
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useWorkspace } from "@/contexts/workspace-context";
import { getWorkspaceConnectors, setWorkspaceSupabaseEnabled, type WorkspaceConnectors } from "@/lib/api/supabase";

export function ConnectorSettings({ workspaceId, initialConnector, administration }: { workspaceId?: string; initialConnector?: string; administration?: string }) {
  const { activeWorkspaceId } = useWorkspace();
  const id = workspaceId ?? activeWorkspaceId;
  const [state, setState] = useState<WorkspaceConnectors>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [githubOpen, setGithubOpen] = useState(initialConnector === "github");

  useEffect(() => {
    let current = true;
    setState(undefined);
    setError("");
    if (id && !administration) void getWorkspaceConnectors(id).then(result => { if (current) setState(result); })
      .catch(reason => { if (current) setError(reason.message); });
    return () => { current = false; };
  }, [id, administration]);

  async function toggle() {
    if (!id || !state?.canManage || !state.hasPaidPlan || saving) return;
    setSaving(true);
    setError("");
    try { setState(await setWorkspaceSupabaseEnabled(id, !state.supabaseEnabled)); }
    catch (reason) { setError((reason as Error).message); }
    finally { setSaving(false); }
  }

  if (administration && id) return <ConnectorAdministration key={id + ':' + administration} workspaceId={id} filter={administration} />;
  return <section aria-label="Workspace connectors" className="mt-6 space-y-4">
    {id && state?.canManage && <Link className="inline-block text-sm underline" href={'/settings/connectors?admin=all&workspace=' + encodeURIComponent(id)}>Workspace administration</Link>}
    {id && <Dialog key={'resend-' + id} defaultOpen={initialConnector === 'resend'}><div className="flex items-center gap-3 rounded-xl border border-line bg-surface-1 px-4 py-3"><ResendIcon /><div className="flex-1"><h2 className="text-sm font-semibold">Resend</h2><p className="text-xs text-fg-muted">Manage email connections for this workspace.</p></div><DialogTrigger asChild><Button size="sm" variant="outline">Manage Resend</Button></DialogTrigger></div><DialogContent className="max-h-[88vh] overflow-auto sm:max-w-3xl"><DialogTitle>Resend connections</DialogTitle><DialogDescription>Manage connections and sharing.</DialogDescription><ResendConnection workspaceId={id} /></DialogContent></Dialog>}
    {id && <Dialog open={githubOpen} onOpenChange={setGithubOpen}><div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-1 px-4 py-3"><GitHubIcon /><div className="flex-1"><h2 className="text-sm font-semibold">GitHub API</h2><p className="text-xs text-fg-muted">Manage GitHub access for repositories, issues and pull requests.</p></div><DialogTrigger asChild><Button variant="outline" size="sm">Manage</Button></DialogTrigger></div><DialogContent className="max-h-[88vh] overflow-auto sm:max-w-4xl"><DialogTitle>GitHub API</DialogTitle><DialogDescription>Manage GitHub API connections for this workspace.</DialogDescription><GitHubApiConnection workspaceId={id} /></DialogContent></Dialog>}
    {id && <Dialog><div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-1 px-4 py-3"><StripeIcon /><div className="flex-1"><h2 className="text-sm font-semibold">Stripe</h2><p className="text-xs text-fg-muted">Manage Stripe access and agent permissions.</p></div><DialogTrigger asChild><Button variant="outline" size="sm" aria-label="Manage Stripe">Manage</Button></DialogTrigger></div><DialogContent className="max-h-[88vh] overflow-auto sm:max-w-4xl"><DialogTitle>Stripe</DialogTitle><DialogDescription>Manage Stripe for this workspace.</DialogDescription><StripeConnectorDetails workspaceId={id} /></DialogContent></Dialog>}
    {error && <p role="alert" className="text-sm text-fg">{error}</p>}
    {id && <Dialog key={id}>
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-1 px-4 py-3">
        <SearchConsoleIcon />
        <div className="min-w-36 flex-1">
          <h2 className="text-sm font-semibold">Google Search Console</h2>
          <p className="text-xs text-fg-muted">Manage Google accounts for search reports, ownership verification, and sitemaps.</p>
        </div>
        <DialogTrigger asChild>
          <Button size="sm" variant="secondary" aria-label="Manage Google Search Console">Manage</Button>
        </DialogTrigger>
      </div>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-3xl overflow-auto">
        <div className="pr-10">
          <DialogTitle>Google Search Console</DialogTitle>
          <DialogDescription>Manage Google connections for this workspace.</DialogDescription>
        </div>
        <SearchConsoleConnection workspaceId={id} />
      </DialogContent>
    </Dialog>}
    {state && !state.hasPaidPlan && <div className="flex min-h-56 flex-col items-center justify-center rounded-xl border border-line bg-surface-1 px-6 py-10 text-center">
      <Network aria-hidden="true" className="mb-4 size-6 text-fg-muted" />
      <h2 className="text-sm font-semibold">Upgrade to manage Supabase</h2>
      <p className="mt-1 max-w-md text-sm text-fg-muted">
        Workspace owners and admins can enable Supabase in {state.name} on any paid Bump AI plan.
      </p>
      {state.canManage && <Button asChild size="sm" className="mt-4">
        <Link href={`/settings/billing?workspace=${encodeURIComponent(id ?? "")}`}>View plans</Link>
      </Button>}
    </div>}
    {state?.hasPaidPlan && <>
      <p className="text-sm text-fg-muted">Manage the connectors available in {state.name}.</p>
      <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface-1">
        <div className="flex items-center gap-3 px-4 py-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-3 text-brand-text"><Database className="size-4" /></span>
          <div className="flex-1"><h2 className="text-sm font-semibold">Bump AI Database</h2>
            <p className="text-xs text-fg-muted">Provisioned when a project needs persistent data.</p></div>
          <span className="shrink-0 rounded-md bg-surface-3 px-2 py-1 text-xs text-fg-muted">Built in</span>
        </div>
        <div className="flex items-center gap-3 px-4 py-3">
          <SupabaseIcon />
          <div className="flex-1"><h2 className="text-sm font-semibold">Supabase</h2>
            <p className="text-xs text-fg-muted">{state.supabaseEnabled ? "Enabled" : "Disabled"} for this workspace{state.supabaseLinked ? " · Organization linked" : ""}</p>
            <p id="supabase-policy-note" className="mt-1 text-xs text-fg-muted">Disabling blocks new setup and agent changes. Existing apps keep their connections.</p>
          </div>
          <Switch aria-label="Enable Supabase for workspace" aria-describedby="supabase-policy-note"
            checked={state.supabaseEnabled} disabled={!state.canManage || saving} onCheckedChange={toggle} />
        </div>
      </div>
      {!state.canManage && <p className="text-xs text-fg-muted">Workspace owners and admins manage these settings.</p>}
    </>}
    {!state && !error && <p className="text-sm text-fg-muted">Loading connector settings…</p>}
  </section>;
}
