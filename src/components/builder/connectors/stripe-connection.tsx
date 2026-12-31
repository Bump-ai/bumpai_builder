"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { ArrowUpRight, Ban, Check, ChevronDown, CircleHelp, Eye, EyeOff, Minus, Plus } from "lucide-react";
import { ShopifyIcon } from './shopify-connection';
import { ShopifyWorkspaceApps } from './shopify-workspace-apps';
import { shopifyChanged, shopifyDocs, shopifyPermissions, shopifySetupPrompt, shopifyWorkspacePath } from '@/lib/builder/shopify';
import { SiStripe } from "react-icons/si";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { apiClient } from "@/lib/api/client";
import { agentPermissionsPath, defaultAgentPermissions, type AgentPermissionChoice, type AgentPermissions } from "@/lib/builder/agent-permissions";
import { stripeChanged, stripePermissions, stripeProjectPath, stripeSetupPrompt, stripeWorkspacePath, type PaymentMode, type StripeState } from "@/lib/builder/stripe-payments";
import { cn } from "@/lib/utils";

const stripeDocs = "https://docs.stripe.com/keys#manage-your-api-keys";
const choices = [
  { value: "allow", label: "Always allow", icon: Check },
  { value: "ask", label: "Ask each time", icon: CircleHelp },
  { value: "deny", label: "Never allow", icon: Ban },
] as const;
const selection = "h-8 rounded-lg border border-line bg-surface-3 px-2 text-xs font-medium text-fg";

export function StripeIcon({ active = false }: { active?: boolean }) {
  return <span className="relative grid size-10 shrink-0 place-items-center rounded-lg bg-[#5840f6] text-white" aria-hidden>
    <SiStripe className="size-7" />
    {active && <span className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border border-surface-2 bg-emerald-500" />}
  </span>;
}

export function StripeKeyForm({ projectId, requestId, mode = "test", disabled, onConnected, onSkip }: {
  projectId: string; requestId?: string; mode?: PaymentMode; disabled?: boolean;
  onConnected: (state: StripeState) => void; onSkip?: () => void;
}) {
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputId = useId();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (disabled || busy || !key.trim()) return;
    setBusy(true); setError("");
    try {
      const state = await apiClient.post<StripeState>(stripeProjectPath(projectId) + "/connection", { key: key.trim(), mode, requestId });
      setKey(""); setShow(false);
      window.dispatchEvent(new Event(stripeChanged));
      onConnected(state);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit} aria-label="Connect Stripe" className="overflow-hidden rounded-2xl border border-line bg-surface-2">
    <h3 className="flex items-center gap-2 border-b border-line px-4 py-3 text-sm font-semibold">Connect Stripe
      <a href={stripeDocs} target="_blank" rel="noreferrer" aria-label="Stripe API key help"><CircleHelp className="size-4 text-fg-muted" /></a>
    </h3>
    <div className="space-y-2 p-4">
      <p className="text-sm text-fg-muted">Enter your Stripe {mode === "test" ? "test" : "live"} restricted API key. You can create one in the <a href={mode === "test" ? "https://dashboard.stripe.com/test/apikeys" : "https://dashboard.stripe.com/apikeys"} target="_blank" rel="noreferrer" className="text-brand-text underline">Stripe dashboard</a>.</p>
      <label htmlFor={inputId} className="block text-sm font-semibold">Stripe restricted API key</label>
      <div className="relative">
        <input id={inputId} type={show ? "text" : "password"} autoComplete="off" spellCheck={false} maxLength={256}
          value={key} onChange={event => setKey(event.target.value)} disabled={busy || disabled} placeholder={`rk_${mode}_…`}
          className="h-9 w-full rounded-lg border border-line bg-surface-1 px-3 pr-10 text-sm" />
        <button type="button" onClick={() => setShow(!show)} className="absolute inset-y-0 right-0 grid w-9 place-items-center text-fg-muted" aria-label={show ? "Hide key" : "Show key"}>
          {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
      <details className="text-xs text-fg-muted"><summary className="cursor-pointer">Stripe key permissions</summary>
        <p className="mt-2">Allow Accounts read to connect. Use Products and Prices read and Checkout Sessions write for checkout. Product creation needs Products and Prices write. To manage a webhook from Payments, allow Webhook Endpoints write.</p>
      </details>
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
    </div>
    <div className="flex justify-end gap-2 border-t border-line p-3">
      {onSkip && <Button type="button" size="sm" variant="ghost" disabled={busy || disabled} onClick={onSkip}>Skip</Button>}
      <Button type="submit" size="sm" disabled={busy || disabled || !key.trim()}>{busy ? "Validating…" : "Submit"}</Button>
    </div>
  </form>;
}

export function StripeConnectorDetails({ workspaceId, projectId, onSetup, onOpenPayments, onChange }: {
  workspaceId: string; projectId?: string; onSetup?: (prompt: string) => void; onOpenPayments?: () => void; onChange?: (enabled: boolean) => void;
}) {
  return <PaymentConnectorDetails provider="Stripe" workspaceId={workspaceId} projectId={projectId} onSetup={onSetup} onOpenPayments={onOpenPayments} onChange={onChange} />;
}

export function PaymentConnectorDetails({ provider, workspaceId, projectId, onSetup, onOpenPayments, onChange, onTry }: {
  provider: 'Stripe' | 'Shopify';
  onTry?: (prompt: string) => void;
  workspaceId: string; projectId?: string; onSetup?: (prompt: string) => void;
  onOpenPayments?: () => void; onChange?: (enabled: boolean) => void;
}) {
  const [workspace, setWorkspace] = useState<{ canManage: boolean; enabled: boolean; configured?: boolean; merchantApps?: boolean }>();
  const [permissions, setPermissions] = useState<AgentPermissions>();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const shopify = provider === 'Shopify';
  const unavailable = shopify && workspace?.configured === false;
  const rows = shopify ? shopifyPermissions : stripePermissions;
  const first = rows[0];
  const changed = shopify ? shopifyChanged : stripeChanged;
  const endpoint = (shopify ? shopifyWorkspacePath : stripeWorkspacePath)(workspaceId), permissionEndpoint = agentPermissionsPath(workspaceId);
  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void apiClient.get<typeof workspace>(endpoint, options).then(value => { if (!controller.signal.aborted) setWorkspace(value); }, reason => { if (!controller.signal.aborted) setError(reason.message); });
    void apiClient.get<AgentPermissions>(permissionEndpoint, options).then(value => { if (!controller.signal.aborted) setPermissions(value); }, reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [endpoint, permissionEndpoint]);
  const values = permissions ?? defaultAgentPermissions;
  const toolRows = rows.slice(1);
  const all = toolRows.every(({ key }) => values[key] === values[toolRows[0].key]) ? values[toolRows[0].key] : "mixed";
  async function update(changes: Partial<AgentPermissions>) {
    setBusy(true); setError("");
    try { setPermissions(await apiClient.patch<AgentPermissions>(permissionEndpoint, changes)); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function toggle() {
    setBusy(true); setError("");
    try {
      const value = await apiClient.patch<NonNullable<typeof workspace>>(endpoint, { enabled: !workspace?.enabled });
      setWorkspace(value); onChange?.(value.enabled); window.dispatchEvent(new Event(changed));
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  const select = (label: string, value: string, change: (choice: AgentPermissionChoice) => void) =>
    <select aria-label={label} className={selection} value={value} disabled={busy || !permissions} onChange={event => change(event.target.value as AgentPermissionChoice)}>
      <option value="mixed" disabled>Mixed</option>{choices.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
    </select>;
  return <div className="space-y-7">
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-2 p-3">
      {shopify ? <ShopifyIcon active={workspace?.enabled && !unavailable} /> : <StripeIcon active={workspace?.enabled} />}
      <div className="flex-1">
        <h3 className="flex items-center gap-2 text-sm font-semibold">{provider} {workspace && <span className={cn("rounded px-1.5 py-0.5 text-[10px]", workspace.enabled && !unavailable ? "bg-emerald-500/15 text-emerald-500" : "bg-surface-3 text-fg-muted")}>{!workspace.enabled ? "Disabled" : unavailable ? "Setup unavailable" : "Enabled"}</span>}</h3>
        <p className="text-xs text-fg-muted">{shopify ? 'Build an e-commerce store' : 'Set up payments'}</p>
      </div>
      {workspace?.canManage && <Button size="sm" variant="outline" disabled={busy} onClick={() => void toggle()}>{workspace.enabled ? "Disable for workspace" : "Enable for workspace"}</Button>}
    </div>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <p className="max-w-xl text-sm text-fg-muted">{shopify ? 'Connect Shopify to sell physical or digital products and manage your store.' : 'Accept payments with your Stripe account. Use test checkout in previews and enable live payments when your site is ready.'}</p>
      {(projectId || onOpenPayments || onTry) && <Button size="sm" disabled={!workspace?.enabled || unavailable} onClick={() => projectId && onSetup ? onSetup(shopify ? shopifySetupPrompt : stripeSetupPrompt) : onTry ? onTry(shopifySetupPrompt) : onOpenPayments?.()}>Try {provider}</Button>}
    </div>
    {unavailable && <p role="status" className="rounded-xl border border-line bg-surface-2 p-4 text-sm text-fg-muted">Shopify connection setup is unavailable. Contact Bump support to finish enabling Shopify, then try again.</p>}
    {shopify && workspace?.enabled && workspace.configured && workspace.merchantApps && workspace.canManage && <ShopifyWorkspaceApps key={endpoint} endpoint={endpoint + "/apps"} />}
    {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
    <section className="space-y-4">
      <h3 className="font-semibold">Manage my agent&apos;s permissions</h3>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-4">
        <div><h4 className="text-sm font-semibold">{first.title}</h4><p className="text-sm text-fg-muted">{first.description}</p></div>
        {select(first.title, values[first.key], value => void update({ [first.key]: value }))}
      </div>
      <div className="rounded-xl border border-line">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-4">
          <div><h4 className="text-sm font-semibold">Manage all permissions</h4><p className="text-sm text-fg-muted">Set the default permission for all tools at once</p></div>
          {select("Manage all permissions", all, value => void update(Object.fromEntries(toolRows.map(({ key }) => [key, value]))))}
        </div>
        <div className="space-y-1 p-4">
          {(expanded ? toolRows : toolRows.slice(0, 3)).map(({ key, title, description }) => <div key={key} className="flex items-center justify-between gap-3 py-2">
            <div><h4 className="text-sm font-semibold">{title}</h4><p className="text-sm text-fg-muted">{description}</p></div>
            <div role="group" aria-label={title} className="flex shrink-0 items-center gap-0.5 rounded-full border border-line p-0.5">
              {choices.map(({ value, label, icon: Icon }) => <button key={value} type="button" aria-label={label} title={label} aria-pressed={values[key] === value} disabled={busy || !permissions}
                className="grid size-7 place-items-center rounded-full text-fg-muted hover:bg-surface-3 aria-pressed:bg-surface-3 aria-pressed:text-fg" onClick={() => void update({ [key]: value })}><Icon className="size-3.5" /></button>)}
            </div>
          </div>)}
          <div className="flex justify-center pt-1"><Button size="sm" variant="outline" className="rounded-full" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? <Minus /> : <Plus />}{expanded ? "View less" : "View more"}</Button></div>
        </div>
      </div>
    </section>
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">Use cases</h3>
      <ul className="list-disc space-y-1 pl-4 text-sm text-fg-muted">{shopify ? <><li>Sell physical and digital products.</li><li>Manage product variants, discounts, and promotions.</li><li>Preview a storefront with Shopify checkout.</li></> : <><li>One-time purchases for downloads, products, and services.</li><li>Recurring prices for memberships and software subscriptions.</li><li>Test purchases from an unpublished preview.</li></>}</ul>
    </section>
    <footer className="flex gap-6 border-t border-line pt-4 text-sm"><div><p className="text-fg-muted">Created by</p>Bump AI</div><div><p className="text-fg-muted">Docs</p><a className="inline-flex items-center gap-1 underline" href={shopify ? shopifyDocs : 'https://docs.stripe.com/payments/checkout'} target="_blank" rel="noreferrer">{shopify ? 'Shopify' : 'Stripe Checkout'} <ArrowUpRight className="size-3" /></a></div></footer>
  </div>;
}

export function StripeApprovalOptions({ busy, onDecide, onceLabel = 'Allow once' }: { busy: boolean; onceLabel?: string; onDecide: (decision: "approve" | "always" | "skip") => void }) {
  return <><Button size="sm" variant="ghost" disabled={busy} onClick={() => onDecide("skip")}>Skip</Button>
    <div className="relative inline-flex">
      <Button size="sm" className="rounded-r-none" disabled={busy} onClick={() => onDecide("always")}>Always allow</Button>
      <DropdownMenu><DropdownMenuTrigger asChild><Button size="sm" className="rounded-l-none border-l border-white/25 px-2" aria-label="More approval options" disabled={busy}><ChevronDown /></Button></DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" className="min-w-32">
          <DropdownMenuItem onSelect={() => onDecide("always")}>Always allow</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onDecide("approve")}>{onceLabel}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div></>;
}
