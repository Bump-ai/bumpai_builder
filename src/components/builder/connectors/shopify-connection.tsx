"use client";

import { useEffect, useId, useState } from "react";
import { ArrowUpRight, ChevronsUpDown, CircleHelp, CreditCard, Ellipsis, Store, Zap } from "lucide-react";
import { SiShopify } from "react-icons/si";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { apiClient } from "@/lib/api/client";
import { shopifyChanged, shopifyDocs, shopifyDomain, shopifyProjectPath, shopifyWorkspacePath, type ShopifyField, type ShopifyState, type ShopifyReadiness } from "@/lib/builder/shopify";
import type { ConnectorLinkRequest, ConnectorLinkState } from "@/lib/builder/connectors";
import { cn } from "@/lib/utils";
import { ShopifyClaimControls } from "./shopify-claim-controls";
import { ShopifyStoreAppForm } from "./shopify-workspace-apps";

const storeSignup = "https://www.shopify.com/free-trial";
const customAppGuide = "/docs/connect-shopify";

export function ShopifyIcon({ active = false }: { active?: boolean }) {
  return <span aria-hidden="true" className="relative grid size-9 shrink-0 place-items-center rounded-lg bg-emerald-500/15">
    <SiShopify className="size-5 text-[#79ad38]" />
    {active && <span className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border border-surface-1 bg-emerald-500" />}
  </span>;
}

export function useShopifyState(projectId?: string) {
  const [result, setResult] = useState<{ projectId: string; data: ShopifyState | null }>();
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    const load = () => {
      void apiClient.get<ShopifyState>(shopifyProjectPath(projectId), { signal: controller.signal })
        .then(data => { if (!controller.signal.aborted) setResult({ projectId, data }); })
        .catch(() => { if (!controller.signal.aborted) setResult({ projectId, data: null }); });
    };
    load();
    window.addEventListener(shopifyChanged, load);
    return () => { controller.abort(); window.removeEventListener(shopifyChanged, load); };
  }, [projectId]);
  return result && result.projectId === projectId ? result.data : undefined;
}

export function ShopifyHeader({ projectId, state, onReconnect }: { projectId: string; state: ShopifyState; onReconnect?: () => void }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!state.store) return null;
  async function disconnect() {
    setBusy(true); setError("");
    try {
      await apiClient.post(shopifyProjectPath(projectId) + "/disconnect", { confirmation: "DISCONNECT" });
      setConfirm(false); setOpen(false);
      window.dispatchEvent(new Event(shopifyChanged));
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  return <>
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip label="Manage Shopify store" side="bottom">
        <PopoverTrigger asChild><button type="button" aria-label="Manage Shopify"
          className="grid size-7 place-items-center rounded-full hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-brand">
          <SiShopify aria-hidden="true" className="size-4 text-[#79ad38]" />
        </button></PopoverTrigger>
      </Tooltip>
      <PopoverContent align="end" className="w-72 space-y-3 p-3">
        <div className="flex items-center gap-2"><ShopifyIcon /><div className="min-w-0"><p className="truncate text-sm font-semibold">{state.store.name}</p><p className="truncate text-xs text-fg-muted">{state.store.domain}</p></div></div>
        {state.needsAuthorization && <p className="text-xs text-fg-muted">Authorize your Shopify account to use store tools.</p>}
        {state.store.lifecycle === 'preview' && <div className="space-y-2 text-xs text-fg-muted">
          <p>Your catalog was created in a Shopify preview store. Claim it if needed, then connect your Shopify account to finish storefront setup.</p>
          {state.canManage && <ShopifyClaimControls endpoint={shopifyProjectPath(projectId)} onConnect={onReconnect ? () => { setOpen(false); onReconnect(); } : undefined} />}
        </div>}
        {error && <p role="alert" className="text-xs text-danger-text">{error}</p>}
        <div className="flex gap-2">
          <Button asChild size="sm" variant="secondary" className="flex-1"><a href={state.store.adminUrl} target="_blank" rel="noreferrer">Visit admin <ArrowUpRight /></a></Button>
          {state.needsAuthorization && onReconnect && <Button size="sm" variant="outline" onClick={() => { setOpen(false); onReconnect(); }}>Reconnect</Button>}
          {state.canManage && <DropdownMenu><DropdownMenuTrigger asChild><Button size="sm" variant="outline" aria-label="More Shopify options"><Ellipsis /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end"><DropdownMenuItem onSelect={() => { setOpen(false); setConfirm(true); }}>Disconnect store</DropdownMenuItem></DropdownMenuContent></DropdownMenu>}
        </div>
      </PopoverContent>
    </Popover>
    <Dialog open={confirm} onOpenChange={value => { if (!busy) setConfirm(value); }}>
      <DialogContent className="sm:max-w-md"><DialogHeader><DialogTitle>Disconnect Shopify?</DialogTitle>
        <DialogDescription>This removes Shopify access from this Bump AI project. The Shopify store and its products stay in Shopify.</DialogDescription></DialogHeader>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <DialogFooter><Button variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>Cancel</Button>
          <Button variant="destructive" disabled={busy} onClick={() => void disconnect()}>Disconnect store</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}

export function ShopifyPaymentsPanel({ store, projectId, onReconnect }: { store: NonNullable<ShopifyState["store"]>; projectId?: string; onReconnect?: () => void }) {
  const [check, setCheck] = useState<ShopifyReadiness>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function checkSetup() {
    if (!projectId) return;
    setBusy(true); setError(""); setCheck(undefined);
    try { setCheck(await apiClient.get<ShopifyReadiness>(shopifyProjectPath(projectId) + "/readiness")); }
    catch (reason) { setError((reason as Error).message || "Could not check Shopify setup. Try again."); }
    finally { setBusy(false); }
  }
  return <div className="grid h-full min-h-64 place-items-center p-6">
    <section className="w-full max-w-[544px] space-y-6 rounded-2xl border border-line p-6">
      <div className="flex items-center gap-3"><ShopifyIcon /><div><h2 className="text-xl font-semibold">Shopify</h2>
        <p className="text-sm text-fg-muted">Your Shopify store is connected to this project</p></div></div>
      <p className="text-sm leading-relaxed text-fg-muted">{store.lifecycle === 'preview'
        ? 'Your catalog uses a Shopify preview connection. Use Manage Shopify store in the header to claim it if needed, then connect your Shopify account to finish storefront and checkout setup.'
        : <>You&apos;re using Shopify to handle payments and e-commerce. Manage your products, orders, and payouts directly from the Shopify admin.</>}</p>
      <a className="inline-flex items-center gap-2 text-sm font-semibold underline" href={store.adminUrl} target="_blank" rel="noreferrer">Open Shopify admin <ArrowUpRight className="size-4" /></a>
      <div className="space-y-3 border-t border-line pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">Checkout setup</h3>
          {projectId && <Button size="sm" variant="outline" disabled={busy} onClick={() => void checkSetup()}>{busy ? "Checking…" : "Check Shopify setup"}</Button>}</div>
        <p className="text-xs leading-relaxed text-fg-muted">Connecting Shopify does not activate payments. Check your plan, payment provider, shipping and markets in Shopify, then place a test order. A private storefront may ask for its password.</p>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        {check && <div role="status" className="space-y-1 rounded-lg border border-line bg-surface-2 p-3 text-sm">
          <p className="font-medium">{check.message}</p>
          {check.connectionMode === 'preview' ? <>
            <p className="text-xs leading-relaxed text-fg-muted">{check.guidance}</p>
            {onReconnect && <Button size="sm" variant="outline" onClick={onReconnect}>Connect Shopify account</Button>}
          </> : <>
            <p className="text-xs text-fg-muted">Plan: {check.plan}{check.developmentStore ? " · Development store" : ""}</p>
            {check.onlineStoreLocked === null && <p className="text-xs text-fg-muted">Shopify’s Online Store status could not be checked.</p>}
          </>}
          {check.plan.trim().toLowerCase() === "trial" && !check.developmentStore && <a className="inline-flex items-center gap-1 text-sm font-medium underline"
            href={store.adminUrl + "/settings/plan"} target="_blank" rel="noreferrer">Choose a Shopify plan <ArrowUpRight className="size-3.5" /></a>}
          <p className="text-xs text-fg-muted">Payment activation and a successful checkout are not verified by this check.</p>
        </div>}
        <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs underline">
          <a href={store.adminUrl + "/settings/plan"} target="_blank" rel="noreferrer">Plan settings</a>
          <a href={store.adminUrl + "/settings/payments"} target="_blank" rel="noreferrer">Payment settings</a>
          <a href="https://help.shopify.com/en/manual/checkout-settings/test-orders" target="_blank" rel="noreferrer">Test order guide</a>
        </div>
      </div>
    </section>
  </div>;
}

export function ShopifyCardIntro({ title, mode }: { title: string; mode: "new" | "existing" | "claim" | "connected" }) {
  const connected = mode === "connected", claim = mode === "claim";
  const rows = [
    { icon: CreditCard, title: "Shopify integration", body: "Manage products, variants and discounts from your builder." },
    { icon: Zap, title: "Sell anything, anywhere", body: "Offer physical or digital products with Shopify checkout." },
    ...(mode === "new" ? [{ icon: Store, title: "Set up a new store", body: "Create your store in Shopify, then connect it to this project." }] : []),
  ];
  return <div className="space-y-3 p-4">
    <h3 className="flex items-center gap-2 text-sm font-semibold"><SiShopify className="size-5 text-[#79ad38]" /> {title}
      <a className="ml-auto text-fg-muted" href={shopifyDocs} target="_blank" rel="noreferrer" aria-label="Shopify documentation"><CircleHelp className="size-4" /></a>
    </h3>
    <p className="text-sm">{claim ? "Manage store ownership and plan options in Shopify Admin." : connected
      ? "Your Shopify store is connected to this project." : "Connect your Shopify catalog and checkout to this project."}</p>
    {!claim && rows.map(({ icon: Icon, title, body }) => <div key={title} className="flex items-start gap-3">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-3"><Icon className="size-4" /></span>
      <div><p className="text-sm font-semibold">{title}</p><p className="text-xs text-fg-muted">{body}</p></div>
    </div>)}
    {connected && <p className="text-xs text-fg-muted">You can disconnect the store later.</p>}
  </div>;
}

function ShopifyFields({ fields }: { fields: ShopifyField[] }) {
  return <dl className="grid min-w-0 grid-cols-[fit-content(min(10rem,45%))_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm leading-snug">
    {fields.map(({ label, value, groups }, index) => groups ? <div key={label + index} className="col-span-2 flex min-w-0 flex-col gap-1.5">
      <dt className="text-fg-muted">{label}{groups.length > 1 && <span className="ml-1.5 text-fg-subtle">{groups.length}</span>}</dt>
      <dd className="min-w-0">
        <ol className="flex flex-col gap-2">
          {groups.map((group, groupIndex) => <li key={groupIndex} className="min-w-0 border-l border-line pl-3">
            <ShopifyFields fields={group} />
          </li>)}
        </ol>
      </dd>
    </div> : <div key={label + index} className="contents">
      <dt className="min-w-0 text-fg-muted [overflow-wrap:anywhere]">{label}</dt>
      <dd className={cn("min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]", value === '—' ? "text-fg-subtle" : "font-medium")}>{value}</dd>
    </div>)}
  </dl>;
}

/** Shared by pending approvals and saved run details so the reviewed payload stays recognizable. */
export function ShopifyActionCard({ title, fields, text, failed, open, onOpenChange, embedded, status }: {
  title: string; fields: ShopifyField[]; text?: string; failed?: boolean;
  open?: boolean; onOpenChange?: (open: boolean) => void; embedded?: boolean; status?: string;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const expanded = open ?? localOpen;
  const contentId = useId();
  const hasDetails = Boolean(fields.length || (text && !failed));
  const header = <><span className="min-w-0 flex-1">{title}</span>
    {(status || failed) && <span role="status" className={failed ? 'text-xs font-medium text-danger-text' : 'text-xs font-medium text-fg-muted'}>{status || 'Failed'}</span>}</>;
  const headerClass = "flex min-h-12 w-full items-center gap-2 px-4 py-3 text-left font-semibold";
  return <div className={embedded ? "min-w-0 text-sm" : "min-w-0 overflow-hidden rounded-3xl border border-line bg-surface-2 text-sm"}>
    {hasDetails ? <button type="button" aria-expanded={expanded} aria-controls={contentId}
      className={headerClass + " hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"}
      onClick={() => onOpenChange ? onOpenChange(!expanded) : setLocalOpen(!expanded)}>
      {header}<ChevronsUpDown aria-hidden="true" className="size-3.5 shrink-0 text-fg-muted" />
    </button> : <h3 className={headerClass}>{header}</h3>}
    {failed && text && <p className="px-4 pb-3 whitespace-pre-line text-fg-muted">{text}</p>}
    {hasDetails && <div id={contentId} hidden={!expanded} className={cn(
      "space-y-3 overflow-y-auto overscroll-contain border-t border-line p-4",
      embedded ? "max-h-[min(26rem,60dvh)]" : "max-h-[min(40rem,max(12rem,calc(100dvh_-_15rem)))]",
    )}>
      <ShopifyFields fields={fields} />
      {text && !failed && <p className="whitespace-pre-line text-fg-muted">{text}</p>}
    </div>}
  </div>;
}

type ShopifyPreviewSetup = {
  available: boolean;
  store: { status: "creating" | "ready" | "unconfirmed"; name?: string; domain?: string } | null;
};

export function ShopifyLinkCard({ projectId, request, disabled, onContinue }: {
  projectId: string; request: ConnectorLinkRequest; disabled?: boolean; onContinue: (prompt: string) => void;
}) {
  const [status, setStatus] = useState<ConnectorLinkState>();
  const [dialog, setDialog] = useState<"choose" | "app" | "waiting" | "retry">();
  const [shop, setShop] = useState("");
  const [stores, setStores] = useState<{ domain: string; name: string }[]>([]);
  const [manualStore, setManualStore] = useState(false);
  const [currentStore, setCurrentStore] = useState<{ domain: string; name: string } | null>(null);
  const [hostedSelection, setHostedSelection] = useState(false);
  const [publicInstall, setPublicInstall] = useState(false);
  const [merchantApps, setMerchantApps] = useState(false);
  const [merchantWorkspace, setMerchantWorkspace] = useState<string>();
  const [authorizationMethod, setAuthorizationMethod] = useState<"manual" | "hosted">("manual");
  const [authorizationAttempt, setAuthorizationAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [resumePending, setResumePending] = useState(false);
  const [preview, setPreview] = useState<ShopifyPreviewSetup>();
  const [country, setCountry] = useState("");
  const [connectStep, setConnectStep] = useState(false);
  const endpoint = "/api/projects/" + encodeURIComponent(projectId) + "/connector-links/" + request.id;
  const previewEndpoint = shopifyProjectPath(projectId) + "/preview/" + request.id;
  const setup = request.setup === "new" ? "new" : "existing";
  useEffect(() => {
    const controller = new AbortController();
    void apiClient.get<ConnectorLinkState>(endpoint, { signal: controller.signal }).then(setStatus, reason => {
      if (!controller.signal.aborted) setError(reason.message);
    });
    return () => controller.abort();
  }, [endpoint]);
  useEffect(() => {
    if (dialog !== "waiting" && dialog !== "retry") return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const start = Date.now();
    async function poll() {
      try {
        const result = await apiClient.get<ConnectorLinkState>(endpoint, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (result.status === "linked") {
          setStatus(result); setDialog(undefined);
          window.dispatchEvent(new Event(shopifyChanged));
          setResumePending(true);
          return;
        }
        if (result.status !== "pending") { setStatus(result); setDialog(undefined); return; }
      } catch { if (controller.signal.aborted) return; }
      if (dialog === 'waiting' && Date.now() - start > 90_000) { setDialog('retry'); return; }
      timer = setTimeout(poll, dialog === 'retry' ? 5000 : 2000);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [dialog, endpoint, authorizationAttempt]);
  useEffect(() => {
    if (!resumePending || disabled) return;
    setResumePending(false);
    onContinue('Resume Shopify connection ' + request.id + '.');
  }, [disabled, onContinue, request.id, resumePending]);

  async function startAuthorization(method: "manual" | "hosted") {
    const popup = window.open("about:blank", "_blank");
    if (!popup) { setError("Allow popups to open Shopify authorization, then try again."); return; }
    popup.opener = null;
    setBusy(true); setError("");
    try {
      const path = method === "manual" ? "/authorize" : "/select-store";
      const body = method === "manual" ? { shop, requestId: request.id } : { requestId: request.id };
      const { url } = await apiClient.post<{ url: string }>(shopifyProjectPath(projectId) + path, body);
      popup.location.replace(url);
      setAuthorizationMethod(method);
      setAuthorizationAttempt(attempt => attempt + 1);
      setDialog("waiting");
    } catch (reason) { popup.close(); setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function openSetup() {
    setError("");
    setConnectStep(false);
    setBusy(true);
    try {
      const configuration = await apiClient.get<{ publicInstall?: boolean; hostedSelection: boolean; merchantApps?: boolean; merchantAppWorkspaceId?: string;
        stores: { domain: string; name: string }[]; currentStore: { domain: string; name: string } | null }>(shopifyProjectPath(projectId) + '/stores');
      setPublicInstall(Boolean(configuration.publicInstall)); setHostedSelection(configuration.hostedSelection);
      setMerchantApps(Boolean(configuration.merchantApps));
      setMerchantWorkspace(configuration.merchantAppWorkspaceId);
      if (configuration.publicInstall) { setDialog('choose'); return; }
      if (setup === "existing") {
        const result = configuration;
        setStores(result.stores);
        setCurrentStore(result.currentStore);
        setManualStore(result.stores.length === 0);
        setShop(current => result.currentStore?.domain || current || (result.stores.length === 1 ? result.stores[0].domain : ""));
        setDialog("choose");
        return;
      }
      const result = await apiClient.get<ShopifyPreviewSetup>(previewEndpoint);
      setPreview(result);
      if (result.store?.domain) setShop(result.store.domain);
      setDialog("choose");
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function createPreview(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const result = await apiClient.post<ShopifyPreviewSetup>(previewEndpoint, { country: country.trim().toUpperCase() });
      setPreview(result);
      if (result.store?.domain) setShop(result.store.domain);
    } catch (reason) {
      const message = (reason as Error).message;
      const result = await apiClient.get<ShopifyPreviewSetup>(previewEndpoint).catch(() => undefined);
      if (result) setPreview(result);
      setError(message);
    } finally { setBusy(false); }
  }
  async function connectPreview() {
    setBusy(true); setError('');
    try {
      await apiClient.post(previewEndpoint + '/connect', {});
      setStatus(await apiClient.get<ConnectorLinkState>(endpoint));
      setDialog(undefined);
      window.dispatchEvent(new Event(shopifyChanged));
      setResumePending(true);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function skip() {
    setBusy(true); setError("");
    try {
      setStatus(await apiClient.post<ConnectorLinkState>(endpoint, { decision: "skip" }));
      onContinue("I skipped Shopify authorization. Continue the previous request where possible and leave Shopify disconnected.");
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  const title = setup === "new" ? "Create Shopify Store" : "Connect Shopify Store";
  const previewStore = preview?.store;
  const showPreviewSetup = setup === "new" && Boolean(preview?.available || previewStore) && !connectStep;
  const showManualSetupHelp = !currentStore && !previewStore && (manualStore || setup === "new" || stores.length === 0);
  return <section aria-label={title} className="overflow-hidden rounded-2xl border border-line bg-surface-2">
    <ShopifyCardIntro title={title} mode={setup} />
    {status?.status === "pending" ? <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line p-3">
      {!status.canCreate && <p role="status" className="mr-auto text-xs text-fg-muted">Shopify authorization is unavailable in this environment.</p>}
      <Button size="sm" variant="ghost" disabled={disabled || busy} onClick={() => void skip()}>Skip</Button>
      <Button size="sm" disabled={disabled || busy || !status.canCreate} onClick={() => void openSetup()}>Allow</Button>
    </div> : <p role="status" className="border-t border-line p-3 text-sm text-fg-muted">{status?.status === "linked" ? "Connected Shopify store" : status?.status === "skipped" ? "Shopify connection skipped" : status ? "Shopify authorization is unavailable for this request." : error || "Checking Shopify connection…"}</p>}
    {!dialog && status?.canCreate && error && <p role="alert" className="px-4 pb-3 text-sm text-danger-text">{error}</p>}
    <Dialog open={Boolean(dialog)} onOpenChange={value => { if (!value && !busy) setDialog(undefined); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-1rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader><DialogTitle>{dialog === "app" ? "Add your Shopify store app" : dialog === "choose" ? showPreviewSetup ? previewStore ? "Your Shopify store is ready" : "Create a Shopify preview store" : "Connect your Shopify store" : "Connecting to Shopify"}</DialogTitle>
          <DialogDescription>{dialog === "app" ? "Enter the credentials for the custom app you created in your store’s Shopify organization. Bump encrypts the secret." : dialog === "choose" ? showPreviewSetup
            ? "Create a store and build its real catalog now. Claiming and Shopify authorization are needed to finish storefront access."
            : "Use a Shopify account that can install apps on this store."
            : dialog === "retry" ? "Bump is still waiting for Shopify to confirm the connection. If Shopify asked you to sign in, sign in there, then retry here."
              : "Finish authorizing in the Shopify tab. If Shopify asks you to sign in, sign in there, then retry here."}</DialogDescription>
        </DialogHeader>
        {dialog === 'app' && merchantWorkspace ? <div className="space-y-4">
          <a href={customAppGuide + '#configure-app'} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-brand-text underline">Set up the app in Shopify <ArrowUpRight className="size-3" aria-hidden="true" /></a>
          <ShopifyStoreAppForm endpoint={shopifyWorkspacePath(merchantWorkspace) + '/apps'} domain={shopifyDomain.test(shop.trim().toLowerCase()) ? shop.trim().toLowerCase() : ''}
            onCancel={() => setDialog('choose')} onSaved={({ domain }) => {
              setStores(current => current.some(store => store.domain === domain) ? current : [...current, { domain, name: domain.split('.')[0] }]);
              setShop(domain);
              setManualStore(false);
              setDialog('choose');
            }} />
        </div> : dialog === 'choose' && publicInstall ? <div className="space-y-4">
          <p className="text-sm text-fg-muted">Choose your store in Shopify, approve access, then confirm this project in Bump.</p>
          {hostedSelection ? <Button className="w-full" disabled={busy} onClick={() => void startAuthorization("hosted")}>Choose a store in Shopify</Button>
            : <p role="status" className="text-sm text-fg-muted">Shopify installation is not available yet. Please contact Bump support.</p>}
          {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        </div> : dialog === "choose" && showPreviewSetup ? previewStore ? <div className="space-y-3">
          {previewStore.status === "ready" ? <>
            <p className="text-sm font-medium">{previewStore.name} · {previewStore.domain}</p>
            <p className="text-sm text-fg-muted">Add products and collections before claiming. Shopify may lock catalog browsing and carts until you claim and authorize the store.</p>
            {preview?.available && <Button className="w-full" disabled={busy} onClick={() => void connectPreview()}>Continue building catalog</Button>}
            {preview?.available && <ShopifyClaimControls endpoint={previewEndpoint} onConnect={() => { setError(""); setConnectStep(true); }} />}
          </> : <>
            <p role="status" className="text-sm">{previewStore.status === "creating" ? "Shopify is creating your store." : "Shopify did not confirm store creation. Check your Shopify setup before starting over."}</p>
            <Button variant="outline" disabled={busy} onClick={() => void openSetup()}>Check again</Button>
          </>}
          {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        </div> : <form className="space-y-4" onSubmit={createPreview}>
          <label className="block space-y-1.5 text-sm"><span>Store country code</span>
            <input required maxLength={2} pattern="[A-Za-z]{2}" value={country} onChange={event => setCountry(event.target.value)} placeholder="US"
              className="h-9 w-full rounded-md border border-line bg-surface-1 px-3 text-sm" /></label>
          {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
          <DialogFooter><Button type="submit" disabled={busy}>{busy ? "Creating store…" : "Create preview store"}</Button></DialogFooter>
        </form> : dialog === "choose" ? <form className="space-y-4" onSubmit={event => { event.preventDefault(); void startAuthorization("manual"); }}>
          {setup === "new" && !previewStore && <a href={storeSignup} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm underline">Create a store in Shopify <ArrowUpRight className="size-4" /></a>}
          {hostedSelection && !currentStore && <Button type="button" className="w-full" disabled={busy} onClick={() => void startAuthorization("hosted")}>Choose a store in Shopify</Button>}
          {currentStore && <p className="text-sm text-fg-muted">Reconnect {currentStore.name}. Your saved products stay in this store.</p>}
          {setup === "existing" && !currentStore && stores.length > 0 && <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">Stores in this workspace</legend>
            {stores.map(store => <label key={store.domain} className={cn("flex cursor-pointer items-center gap-3 rounded-xl border p-3", !manualStore && shop === store.domain ? "border-brand bg-brand/10" : "border-line")}>
              <input type="radio" name="shopify-store" checked={!manualStore && shop === store.domain}
                onChange={() => { setShop(store.domain); setManualStore(false); }} />
              <ShopifyIcon /><span className="min-w-0"><span className="block truncate text-sm font-medium">{store.name}</span><span className="block truncate text-xs text-fg-muted">{store.domain}</span></span>
            </label>)}
            <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-line p-3 text-sm">
              <input type="radio" name="shopify-store" checked={manualStore} onChange={() => { setManualStore(true); setShop(""); }} />Connect another store
            </label>
          </fieldset>}
          {(currentStore || manualStore || setup === "new" || stores.length === 0) && <label className="block space-y-1.5 text-sm"><span>Shopify store address</span>
            <input autoComplete="off" required maxLength={500} value={shop} readOnly={Boolean(previewStore?.domain || currentStore)} onChange={event => setShop(event.target.value)} placeholder="your-store.myshopify.com or Shopify admin URL"
              className="h-9 w-full rounded-md border border-line bg-surface-1 px-3 text-sm focus-visible:outline-brand" /></label>}
          {showManualSetupHelp && <div className="space-y-2 text-xs text-fg-muted">
            <p><a href="https://admin.shopify.com" target="_blank" rel="noreferrer" className="underline">Find my store in Shopify</a>, then paste its address here.</p>
            <div className="space-y-1 rounded-lg border border-line bg-surface-2 p-3">
              <p className="font-semibold text-fg">First time connecting this store?</p>
              {merchantWorkspace ? <>
                <p>Save the custom app for this store, then authorize the connection in Shopify.</p>
                <Button type="button" size="sm" variant="outline" onClick={() => { setError(''); setDialog('app'); }}>Add store app</Button>
              </> : <>
                <p>{merchantApps ? 'Ask a workspace owner or admin to save the custom app for this store.' : 'If Bump hasn’t set up this store yet, follow the guide to create a Shopify app and request secure setup with Bump.'}</p>
                <a href={customAppGuide} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand-text underline">Set up this Shopify store <ArrowUpRight className="size-3" aria-hidden="true" /></a>
              </>}
            </div>
          </div>}
          {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
          <DialogFooter><Button type="button" variant="ghost" onClick={() => setDialog(undefined)} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={busy || !shop.trim()}>{busy ? "Opening Shopify…" : "Connect to Bump"}</Button></DialogFooter>
        </form> : <>
          {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
          {publicInstall ? <p className="text-xs text-fg-muted">If Shopify keeps rejecting the install, <a href="/support" target="_blank" rel="noreferrer" className="underline">contact Bump Support</a>.</p>
            : <div className="space-y-1 rounded-lg border border-line bg-surface-2 p-3 text-xs text-fg-muted">
              <p className="font-semibold text-fg">Seeing “This installation link can’t be used”?</p>
              <p>Confirm Bump is configured for this store before retrying. The guide shows what to prepare and how to get help.</p>
              <a href={customAppGuide + "#troubleshooting"} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand-text underline">Fix the Shopify connection <ArrowUpRight className="size-3" aria-hidden="true" /></a>
            </div>}
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => { setError(""); setDialog("choose"); }}>Go back</Button>
            <Button disabled={busy} onClick={() => void startAuthorization(authorizationMethod)}>{busy ? "Opening Shopify…" : "Retry authorization"}</Button>
          </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  </section>;
}

export function ShopifyProductCount({ count }: { count?: number }) {
  if (!count) return null;
  return <span className={cn("ml-2 rounded bg-surface-3 px-1.5 py-0.5 text-xs font-normal text-fg-muted")}>{count} {count === 1 ? "product" : "products"}</span>;
}
