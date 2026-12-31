"use client";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/lib/api/client";
import { GOOGLE_SCOPES, type ConnectorLinkRequest, type ConnectorRequest, type ConnectorState } from "@/lib/builder/connectors";
import { authorizeSearchConsole, connectorBase, openSearchConnector, SearchConsoleIcon } from "../connectors/search-console-connection";
import { GitHubIcon } from '../connectors/github-git-settings';
import { openGitHubConnector } from '../connectors/github-api-connection';
import { ShopifyActionCard, ShopifyCardIntro, ShopifyLinkCard } from '../connectors/shopify-connection';
import { isShopifyTool, shopifyActionFields, shopifyApprovalSkippedPrompt } from '@/lib/builder/shopify';
import { StripeKeyForm, StripeApprovalOptions } from '../connectors/stripe-connection';
import { stripeDetailFields, stripePermissions } from '@/lib/builder/stripe-payments';
import { StripeActionDetails, StripeProductHelp } from './stripe-action-details';
import { ResendSendCard } from './resend-send-card';
import { ConnectorLinkCard } from './connector-link-card';

type ConnectionActionRequest = Exclude<ConnectorRequest, ConnectorLinkRequest>;

export function ConnectorRequestCard({ projectId, request, disabled, onContinue }: {
  projectId: string; request: ConnectorRequest; disabled?: boolean; onContinue: (prompt: string) => void;
}) {
  if (request.kind === "link" && request.connector === "shopify") return <ShopifyLinkCard projectId={projectId} request={request} disabled={disabled} onContinue={onContinue} />;
  if (request.kind === "link" && request.connector === "stripe") return <StripeLinkCard projectId={projectId} request={request} disabled={disabled} onContinue={onContinue} />;
  if (request.kind === "link") return <ConnectorLinkCard projectId={projectId} request={request} disabled={disabled} onContinue={onContinue} />;
  if (request.kind === 'resend-approval') return <ResendSendCard projectId={projectId} id={request.id} disabled={disabled} onContinue={onContinue} />;
  if (request.kind === "agent-approval") return <AgentApprovalCard projectId={projectId} request={request} disabled={disabled} onContinue={onContinue} />;
  if (request.kind === 'github-approval' || request.kind === 'github-reconnect') return <GitHubRequestCard projectId={projectId} request={request} disabled={disabled} onContinue={onContinue} />;
  return <GoogleConnectorRequestCard projectId={projectId} request={request} disabled={disabled} onContinue={onContinue} />;
}

function StripeLinkCard({ projectId, request, disabled, onContinue }: { projectId: string; request: ConnectorLinkRequest; disabled?: boolean; onContinue: (prompt: string) => void }) {
  const endpoint = `/api/projects/${projectId}/connector-links/${request.id}`;
  const [state, setState] = React.useState<{ status: string; canCreate: boolean }>();
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    if (disabled) return;
    const controller = new AbortController();
    void apiClient.get<NonNullable<typeof state>>(endpoint, { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setState(value); }, reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [disabled, endpoint]);
  if (state?.status === 'pending' && state.canCreate) return <StripeKeyForm projectId={projectId} requestId={request.id} disabled={disabled}
    onConnected={() => { setState({ status: 'linked', canCreate: false }); onContinue('I connected my Stripe test account to this project. Continue the previous request in test mode.'); }}
    onSkip={() => { void apiClient.post<NonNullable<typeof state>>(endpoint, { decision: 'skip' }).then(setState, reason => setError(reason.message)); }} />;
  return <section className="rounded-xl border border-line bg-surface-2 p-4 text-sm" role={error ? 'alert' : 'status'}>{error || (state?.status === 'linked' ? 'Connected Stripe' : state?.status === 'skipped' ? 'Stripe connection skipped' : state ? 'Stripe connection request unavailable.' : 'Checking Stripe connection request…')}</section>;
}

function GitHubRequestCard({ projectId, request, disabled, onContinue }: { projectId: string; request: ConnectionActionRequest; disabled?: boolean; onContinue: (prompt: string) => void }) {
  const reconnect = request.kind === 'github-reconnect';
  const [status, setStatus] = React.useState(reconnect ? 'pending' : 'loading');
  const [details, setDetails] = React.useState<unknown>();
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const endpoint = `/api/projects/${projectId}/github/requests/${request.id}`;
  React.useEffect(() => {
    if (reconnect || disabled) return;
    let active = true;
    void apiClient.get<{ status: string; details: unknown }>(endpoint).then(result => { if (active) { setStatus(result.status); setDetails(result.details); } }, reason => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [endpoint, reconnect, disabled]);
  async function decide(decision: string) {
    setBusy(true); setError('');
    try {
      const result = await apiClient.post<{ status: string }>(endpoint, { decision });
      setStatus(result.status);
      if (result.status === 'completed') onContinue(`The GitHub action ${request.id} was approved and executed. Check the target repository for the result; do not repeat the write. Continue with the remaining work.`);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="overflow-hidden rounded-2xl border border-line bg-surface-2" aria-label="GitHub connection request">
    <div className="space-y-3 p-4"><h3 className="flex items-center gap-2 text-sm font-semibold"><GitHubIcon />{reconnect ? 'Check connection: ' : 'Approve action: '}{request.name}</h3><p className="text-sm">{request.description}</p><code className="block break-all text-xs text-fg-muted">{request.method} {request.path}</code>
      {details !== undefined && <details open><summary className="cursor-pointer text-xs text-fg-muted">Action details</summary><pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-surface-1 p-3 text-xs">{JSON.stringify(details, null, 2)}</pre></details>}
      {status !== 'pending' && <p role="status" className="text-xs capitalize text-fg-muted">{status}</p>}{error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
    </div>
    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line p-3"><Button variant="ghost" size="sm" className="mr-auto" onClick={() => openGitHubConnector(request.connectionId)}>Open settings</Button>
      {status === 'pending' && (reconnect ? <><Button variant="ghost" size="sm" onClick={() => setStatus('skipped')}>Skip</Button><Button size="sm" disabled={disabled} onClick={() => onContinue('I updated the GitHub API connection. Check its configuration and retry the previously blocked read. Request fresh approval for any writes.')}>Check again</Button></> : <><Button variant="ghost" size="sm" disabled={busy || disabled} onClick={() => void decide('skip')}>Skip</Button><Button variant="outline" size="sm" disabled={busy || disabled} onClick={() => void decide('always')}>Always allow</Button><Button size="sm" disabled={busy || disabled} onClick={() => void decide('approve')}>Approve once</Button></>)}
    </div>
  </section>;
}

function AgentApprovalCard({ projectId, request, disabled, onContinue }: {
  projectId: string; request: ConnectionActionRequest; disabled?: boolean; onContinue: (prompt: string) => void;
}) {
  const [status, setStatus] = React.useState('loading');
  const [details, setDetails] = React.useState<Record<string, unknown>>();
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [retry, setRetry] = React.useState(0);
  const endpoint = '/api/projects/' + encodeURIComponent(projectId) + '/agent-actions/' + request.id;
  React.useEffect(() => {
    if (disabled) return;
    let current = true;
    setStatus('loading'); setError('');
    void apiClient.get<{ status: string; details?: Record<string, unknown> }>(endpoint).then(value => {
      if (current) { setStatus(value.status); if (value.details) setDetails(value.details); }
    }, reason => { if (current) { setError(reason.message); setStatus('unavailable'); } });
    return () => { current = false; };
  }, [disabled, endpoint, retry]);
  const shopify = isShopifyTool(request.tool ?? '');
  const shopifyFields = details ? shopifyActionFields(details) : request.shopifyFields ?? [];
  const shopifySetup = request.tool === 'enable_shopify' || request.tool === 'shopify_connect_store';
  const shopifyClaim = request.tool === 'shopify_claim_store';
  const shopifyMode = shopifyClaim ? 'claim' : details?.setup === 'new' ? 'new' : 'existing';
  const shopifyTitle = shopifyClaim ? 'Claim store' : shopifySetup ? shopifyMode === 'new' ? 'Create Shopify Store' : 'Connect Shopify Store'
    : request.tool === 'shopify_create_products' && shopifyFields.some(field => field.label === 'Products' && (field.groups?.length ?? 0) > 1) ? 'Create products' : request.name;
  const stripe = !shopify && stripePermissions.some(permission => permission.title === request.name);
  const product = stripe && request.name === 'Create product';
  const account = stripe && request.name === 'Get stripe account info';
  const fields = stripe && details ? stripeDetailFields(details) : [];
  const resume = () => onContinue(`Resume approved Builder action ${request.id}.`);
  async function decide(decision: 'approve' | 'always' | 'skip') {
    setBusy(true); setError('');
    try {
      const result = await apiClient.post<{ status: string }>(endpoint, { decision });
      setStatus(result.status);
      if (result.status === 'approved') resume();
      if (shopify && result.status === 'skipped') onContinue(shopifyApprovalSkippedPrompt);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  if (shopify && (disabled || !['pending', 'approved', 'unavailable'].includes(status))) return null;
  const shopifyStatus = status === 'pending' ? undefined : status === 'approved' ? 'Approved' : 'Unavailable';
  if (shopify) return <section aria-label={shopifyTitle} className="overflow-hidden rounded-2xl border border-line bg-surface-2">
    {shopifySetup || shopifyClaim ? <ShopifyCardIntro title={shopifyTitle} mode={shopifyMode} />
      : <ShopifyActionCard title={shopifyTitle + '?'} fields={shopifyFields} status={shopifyStatus} embedded />}
    {error && <p role="alert" className="px-4 pb-2 text-sm text-danger-text">{error}</p>}
    {(shopifySetup || shopifyClaim) && shopifyStatus && <p role="status" className="px-4 pb-3 text-xs text-fg-muted">{shopifyStatus}</p>}
    {status === 'unavailable' && <Button className="m-3" size="sm" variant="secondary" disabled={disabled} onClick={() => setRetry(value => value + 1)}>Retry request</Button>}
    {(status === 'pending' || status === 'approved') && <div className="flex flex-wrap justify-end gap-2 border-t border-line p-3">
      {status === 'approved' ? <Button size="sm" disabled={busy || disabled} onClick={resume}>Resume approved action</Button>
        : shopifySetup || shopifyClaim ? <><Button size="sm" variant="ghost" disabled={busy || disabled} onClick={() => void decide('skip')}>Skip</Button><Button size="sm" disabled={busy || disabled} onClick={() => void decide('approve')}>{shopifyClaim ? 'Get admin link' : 'Allow'}</Button></>
        : <StripeApprovalOptions busy={Boolean(busy || disabled)} onceLabel={shopifyTitle + ' once'} onDecide={decision => void decide(decision)} />}
    </div>}
  </section>;
  if (account && status === 'pending') return <section aria-label={request.name} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-line bg-surface-2 px-4 py-3">
    <h3 className="text-sm font-semibold">{request.name}{details?.mode === 'live' ? ' · Live mode' : ''}</h3>
    <div className="flex gap-2"><StripeApprovalOptions busy={Boolean(busy || disabled)} onDecide={decision => void decide(decision)} /></div>
    {error && <p role="alert" className="w-full text-sm text-danger-text">{error}</p>}
  </section>;
  return <section aria-label="Approve Builder action" className="overflow-hidden rounded-2xl border border-line bg-surface-2">
    <div className="space-y-2 p-4"><h3 className="flex items-center gap-2 text-sm font-semibold">{product ? <>Create Stripe product and price <StripeProductHelp /></> : request.name}</h3>
      {!product && !account && <p className="text-sm text-fg-muted">{request.description}</p>}
      {status === 'pending' && fields.length > 0 && <div className="border-t border-line pt-3"><StripeActionDetails fields={fields} /></div>}
      {!stripe && status === 'pending' && details && Object.keys(details).length > 0 && <details className="text-xs"><summary className="cursor-pointer">Action details</summary><pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-surface-1 p-3">{JSON.stringify(details, null, 2)}</pre></details>}
      {status !== 'pending' && <p role="status" className="text-xs capitalize text-fg-muted">{status === 'loading' ? 'Checking request…' : status}</p>}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      {status === 'unavailable' && <Button size="sm" variant="secondary" disabled={disabled} onClick={() => setRetry(value => value + 1)}>Retry request</Button>}
    </div>
    {(status === 'pending' || status === 'approved') && <div className="flex flex-wrap justify-end gap-2 border-t border-line p-3">
      {status === 'pending' ? stripe ? <StripeApprovalOptions busy={Boolean(busy || disabled)} onDecide={decision => void decide(decision)} /> : <><Button size="sm" variant="ghost" disabled={busy || disabled} onClick={() => void decide('skip')}>Skip</Button><Button size="sm" variant="secondary" disabled={busy || disabled} onClick={() => void decide('always')}>Always allow</Button><Button size="sm" disabled={busy || disabled} onClick={() => void decide('approve')}>Approve once</Button></> : <Button size="sm" disabled={busy || disabled} onClick={resume}>Resume approved action</Button>}
    </div>}
  </section>;
}

function GoogleConnectorRequestCard({ projectId, request, disabled, onContinue }: {
  projectId: string; request: ConnectionActionRequest; disabled?: boolean; onContinue: (prompt: string) => void;
}) {
  const [status, setStatus] = React.useState("loading"), [error, setError] = React.useState(""), [busy, setBusy] = React.useState(false);
  const base = connectorBase(projectId), endpoint = base + "/connector-requests/" + request.id;
  React.useEffect(() => {
    let current = true;
    void apiClient.get<{ status: string }>(endpoint).then(result => { if (current) setStatus(result.status); }, error => { if (current) { setError(error.message); setStatus("unavailable"); } });
    return () => { current = false; };
  }, [endpoint]);
  async function act(decision: "skip" | "approve" | "reconnect") {
    setBusy(true); setError("");
    try {
      if (decision === "reconnect") {
        await authorizeSearchConsole(base, async () => {
          const state = await apiClient.get<ConnectorState>(base + "/connectors");
          const connection = state.connections.find(item => item.id === request.connectionId);
          if (!connection?.mine) throw new Error("The connection owner needs to approve the additional Google permissions.");
          const scopes = [...new Set([GOOGLE_SCOPES[0].id, ...connection.selectedScopes, ...connection.scopes, ...(request.scopes || [])])];
          return { scopes, connectionId: connection.id, accountOnly: !state.published };
        });
        await apiClient.post(endpoint, { decision: "skip" });
        setStatus("reconnected"); onContinue("I reauthorized Google Search Console. Continue my previous request using the updated permissions.");
      } else {
        const result = await apiClient.post<{ status: string }>(endpoint, { decision });
        setStatus(result.status);
        if (decision === "approve") onContinue("The connector action was approved and completed through Bump AI. Recheck the current Search Console setup and continue with the remaining steps. Do not repeat completed writes. Do not publish automatically.");
      }
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  const pending = status === "pending";
  return <section aria-label={request.kind === "reconnect" ? "Reconnect Google Search Console" : "Approve connector action"} className="w-full overflow-hidden rounded-2xl border border-line bg-surface-2">
    <div className="space-y-3 p-4"><h3 className="flex items-center gap-2 text-sm font-semibold"><span className="[&>span]:size-6 [&_svg]:size-5"><SearchConsoleIcon /></span>{request.kind === "reconnect" ? "Reconnect " : "Approve action for "}{request.name}</h3>
      {request.kind === "reconnect" ? <><p className="text-sm">This step needs additional Google permissions. Your existing grants are preserved.</p><ul className="list-disc space-y-2 pl-5">{request.scopes?.map(scope => <li key={scope} className="text-sm font-semibold">{GOOGLE_SCOPES.find(item => item.id === scope)?.label}<code className="mt-0.5 block break-all text-xs font-normal text-fg-muted">{scope}</code></li>)}</ul></> : <><p className="text-sm">{request.description}</p><code className="block break-all rounded bg-surface-1 p-2 text-xs">{request.method} {request.path}</code></>}
      {!pending && <p role="status" className="text-xs capitalize text-fg-muted">{status === "loading" ? "Checking request…" : status}</p>}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
    </div>
    <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2"><Button size="sm" variant="ghost" onClick={() => openSearchConnector(request.connectionId)}>Open settings</Button>
      {pending && <><Button size="sm" variant="ghost" className="ml-auto" disabled={busy || disabled} onClick={() => void act("skip")}>Skip</Button><Button size="sm" disabled={busy || disabled} onClick={() => void act(request.kind === "reconnect" ? "reconnect" : "approve")}>{busy ? "Working…" : request.kind === "reconnect" ? "Reconnect" : "Approve once"}</Button></>}
    </div>
  </section>;
}
