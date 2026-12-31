"use client";

import * as React from "react";
import { LockKeyhole, Plus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/lib/api/client";
import type { ConnectorLinkRequest, ConnectorLinkState } from "@/lib/builder/connectors";
import { ConnectorCatalog } from '../connector-catalog';
import { ResendIcon } from '../connectors/resend-connection';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { resendChanged } from '@/lib/builder/resend';
import { openGitHubConnector } from "../connectors/github-api-connection";
import { GitHubIcon } from "../connectors/github-git-settings";
import { openSearchConnector, SearchConsoleIcon } from "../connectors/search-console-connection";

const statusText = {
  linked: "Linked to this project",
  skipped: "Connection skipped",
  expired: "Connection request expired",
};

export function ConnectorLinkCard({ projectId, request, disabled, onContinue }: {
  projectId: string;
  request: ConnectorLinkRequest;
  disabled?: boolean;
  onContinue: (prompt: string) => void;
}) {
  const [state, setState] = React.useState<ConnectorLinkState>();
  const [selected, setSelected] = React.useState<string>();
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const group = React.useId();
  const endpoint = "/api/projects/" + encodeURIComponent(projectId) + "/connector-links/" + request.id;
  const github = request.connector === "github";
  const resend = request.connector === 'resend';
  const [configure, setConfigure] = React.useState(false);
  const [viewAccount, setViewAccount] = React.useState<string>();
  const [recoveringConnection, setRecoveringConnection] = React.useState<string>();
  const [popup, setPopup] = React.useState<Window | null>(null);
  const pending = state?.status === "pending";
  const savedResend = resend && !!state?.connections.length;

  React.useEffect(() => {
    let controller: AbortController;
    const refresh = () => {
      controller?.abort();
      const next = new AbortController();
      controller = next;
      setError("");
      void apiClient.get<ConnectorLinkState>(endpoint, { signal: next.signal }).then(result => {
        if (next.signal.aborted) return;
        setState(result);
        setSelected(current => {
          if (result.connections.some(item => item.id === current)) return current;
          if (resend && result.connections.length === 1) return result.connections[0].id;
          return undefined;
        });
      }, reason => { if (!next.signal.aborted) setError(reason.message); });
    };
    refresh();
    const event = resend ? resendChanged : github ? "bump:github-connector-changed" : "bump:search-connector-changed";
    window.addEventListener(event, refresh);
    return () => { controller.abort(); window.removeEventListener(event, refresh); };
  }, [endpoint, github, resend]);

  async function decide(decision: "link" | "skip", id = selected) {
    setBusy(true);
    setError("");
    try {
      const result = await apiClient.post<ConnectorLinkState>(endpoint, { decision, connectionId: id });
      setState(result);
      if (decision === "link" && result.status === "linked") {
        setConfigure(false);
        if (resend) window.dispatchEvent(new Event(resendChanged));
        onContinue("I linked " + request.name + " to this project. " + (resend ? "Check the connection using resend_configuration, then continue my request." : "Continue my previous request using the linked connection."));
      } else if (resend && result.status === 'skipped') {
        onContinue("I skipped Resend setup. Continue with the parts of my request that work without sending email.");
      }
    } catch (reason) {
      if (resend && configure && id) {
        setRecoveringConnection(id);
        setConfigure(false);
        const latest = await apiClient.get<ConnectorLinkState>(endpoint).catch(() => undefined);
        if (latest) setState(latest);
        setSelected(id);
      }
      setError(reason instanceof Error ? reason.message : "The connection request could not be updated.");
    } finally {
      setBusy(false);
    }
  }

  return <section aria-label={"Connect to " + request.name} className="w-full overflow-hidden rounded-2xl border border-line bg-surface-2">
    <div className="space-y-3 p-4">
      <div className="flex items-center gap-2"><h3 className="flex flex-1 items-center gap-2 text-sm font-semibold">
        {resend ? <ResendIcon /> : github ? <GitHubIcon /> : <SearchConsoleIcon className="size-6 rounded-md [&_svg]:size-5" />}
        Connect to {request.name}
      </h3>
      {savedResend && pending && state?.canCreate && <Button size="sm" variant="secondary" disabled={busy || disabled} onClick={() => {
        setPopup(null); setViewAccount(undefined); setConfigure(true);
      }}>New connection</Button>}
      {resend && pending && !savedResend && state?.canCreate && <Button size="sm" disabled={busy || disabled} onClick={() => {
        setViewAccount(undefined); setPopup(window.open('about:blank', '_blank', 'popup,width=620,height=760')); setConfigure(true);
      }}>Connect</Button>}</div>
      {resend ? <><a className="text-xs underline" href="https://resend.com/docs" target="_blank" rel="noreferrer">View documentation</a>{pending && <p className="text-xs text-fg-muted">{savedResend ? "Select a connection to link to this project, or create a new one." : "Private by default. Linking lets this project send email through your Resend account."}</p>}</> : <p className="text-sm text-fg-muted">{request.description}</p>}
      {pending && <fieldset disabled={busy || disabled} className="min-w-0 space-y-2">
        <legend className="sr-only">Choose a connection</legend>
        {!resend && state.canCreate && <Button size="sm" variant="secondary" className="mb-1" disabled={busy || disabled}
          onClick={() => github ? openGitHubConnector(undefined, true) : openSearchConnector(undefined, true)}>
          <Plus /> New
        </Button>}
        {state.connections.map(connection => {
          const VisibilityIcon = connection.visibility === "private" ? LockKeyhole : Users;
          return <div key={connection.id} className="flex min-w-0 items-center gap-2 rounded-lg border border-line bg-surface-1 px-3 py-2.5 text-sm has-checked:border-brand"><label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
            <input name={group} type="radio" checked={selected === connection.id} onChange={() => setSelected(connection.id)} className="shrink-0 accent-brand" />
            <span className="min-w-0 flex-1 break-words">{connection.name}</span>
            <span className="inline-flex shrink-0 items-center gap-1 text-xs text-fg-muted"><VisibilityIcon className="size-3" aria-hidden />{connection.visibility === "private" ? "Private" : "Shared"}</span>
          </label>{resend && <Button size="sm" variant="ghost" aria-label={"View " + connection.name} onClick={() => {
            setViewAccount(connection.id); setPopup(null); setConfigure(true);
          }}>View</Button>}</div>;
        })}
        {!resend && !state.connections.length && <p className="text-xs text-fg-muted">{state.canCreate ? "No available connections yet. Create one to continue." : "No available connections. Authorization is unavailable in this environment."}</p>}
      </fieldset>}
      {!state && !error && <p role="status" className="text-xs text-fg-muted">Loading connections…</p>}
      {state && state.status !== "pending" && <p role="status" className="text-xs text-fg-muted">{statusText[state.status]}</p>}
      {error && <p role="alert" className="text-sm text-danger-text">{recoveringConnection && 'Your connection was saved. '}{error}</p>}
    </div>
    {pending && <div className="flex flex-wrap justify-end gap-2 border-t border-line p-3">
      <Button size="sm" variant="ghost" disabled={busy || disabled} onClick={() => void decide("skip")}>Skip</Button>
      {resend && !savedResend && state?.canCreate && <Button size="sm" variant="secondary" disabled={busy || disabled} onClick={() => { setViewAccount(undefined); setPopup(null); setConfigure(true); }}>Configure</Button>}
      {(!resend || savedResend || !state.canCreate) && <Button size="sm" disabled={busy || disabled || !selected} onClick={() => void decide("link")}>Link to project</Button>}
    </div>}
    {resend && configure && <Dialog open onOpenChange={open => { if (!open) { popup?.close(); setConfigure(false); } }}><DialogContent className="h-[calc(100dvh-2rem)] w-[calc(100%-1.5rem)] max-w-[1200px] grid-rows-[minmax(0,1fr)] gap-0 overflow-hidden rounded-2xl p-0">
      <DialogTitle className="sr-only">Connectors</DialogTitle><DialogDescription className="sr-only">Set up the Resend connection for this project.</DialogDescription>
      <ConnectorCatalog projectId={projectId} initialResend resendSetup={{create:!viewAccount, initialAccountId:viewAccount, direct:popup, onClose:() => setConfigure(false), onConnected:id => decide('link', id)}}
        onTool={view => { window.location.assign('/projects/' + encodeURIComponent(projectId) + '/builder?view=' + view); }} />
    </DialogContent></Dialog>}
  </section>;
}
