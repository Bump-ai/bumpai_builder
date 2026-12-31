"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronDown, CreditCard, Ellipsis, FlaskConical, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import { formatStripeAmount as money, stripeChanged, stripeProjectPath, stripeSetupPrompt, type PaymentMode, type PaymentReport, type StripeState } from "@/lib/builder/stripe-payments";
import { StripeKeyForm } from "./connectors/stripe-connection";

const card = "rounded-xl border border-line bg-surface-2";
const selectClass = "h-8 max-w-full rounded-lg border border-line bg-surface-2 px-2.5 text-xs font-medium";
function Status({ children, positive }: { children: ReactNode; positive?: boolean }) {
  return <span className={cn("rounded px-1.5 py-0.5 text-xs", positive ? "bg-emerald-500/15 text-emerald-500" : "bg-surface-3 text-fg-muted")}>{children}</span>;
}
function Chart({ label, points, color, format, formatTick = format, counts = false }: {
  label: string;
  points: { date: string; value: number | null }[];
  color: string;
  format: (value: number) => string;
  formatTick?: (value: number) => string;
  counts?: boolean;
}) {
  const gradient = useId();
  const frame = useRef<HTMLDivElement>(null);
  const [pixelWidth, setPixelWidth] = useState(790);
  const [hover, setHover] = useState<{ index: number; x?: number; y?: number }>();
  useEffect(() => {
    const node = frame.current;
    if (!node) return;
    const observer = new ResizeObserver(entries => setPixelWidth(Math.max(150, entries[0].contentRect.width)));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const values = points.map(point => point.value ?? 0);
  const minimum = Math.min(0, ...values), peak = Math.max(1, ...values);
  const maximum = counts ? Math.ceil((peak + 1) / 3) * 3 : peak * 1.18, span = maximum - minimum;
  const left = 56, width = pixelWidth - left - 16, top = 18, height = 198;
  const xy = (i: number) => [left + width * i / Math.max(1, values.length - 1), top + height * (maximum - values[i]) / span];
  const segments: string[][] = [];
  points.forEach(({ value }, i) => {
    if (value === null) return;
    if (!i || points[i - 1].value === null) segments.push([]);
    segments.at(-1)!.push(xy(i).join(","));
  });
  const ticks = [...new Set([0, Math.floor((points.length - 1) / 3), Math.floor(2 * (points.length - 1) / 3), points.length - 1])];
  const grid = Array.from({ length: 4 }, (_, i) => [top + i * height / 3, maximum - i * span / 3]);
  const active = hover && points[hover.index];
  const [activeX, activeY] = active && hover ? xy(hover.index) : [0, 0];
  const activeValue = active && (active.value === null ? "Net unavailable" : format(active.value));
  const pointerX = hover?.x ?? activeX;
  const tooltipWidth = 128;
  const tooltipLeft = Math.max(0, Math.min(
    pixelWidth - tooltipWidth,
    pointerX + tooltipWidth + 10 <= pixelWidth ? pointerX + 10 : pointerX - tooltipWidth - 10,
  ));
  const tooltipTop = Math.max(top, Math.min(top + height - 60, (hover?.y ?? activeY) - 30));

  return <div ref={frame} className={cn(card, "overflow-hidden px-2 py-2")}>
    <div className="relative rounded focus-visible:outline-2 focus-visible:outline-brand" tabIndex={points.length ? 0 : undefined}
      role="group" aria-label={`${label} chart. Use the arrow keys to explore dates.`}
      onFocus={event => {
        if (event.currentTarget.matches(":focus-visible") && points.length) setHover({ index: 0 });
      }}
      onBlur={() => setHover(undefined)}
      onKeyDown={event => {
        if (event.key === "Escape") { setHover(undefined); return; }
        const last = points.length - 1;
        const index = hover?.index ?? 0;
        const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: last }[event.key];
        if (next === undefined || last < 0) return;
        event.preventDefault();
        setHover({ index: Math.max(0, Math.min(last, next)) });
      }}>
    <svg role="img" aria-label={label} viewBox={`0 0 ${pixelWidth} 250`} className="block h-[250px] w-full overflow-visible"
      onPointerMove={event => {
        const bounds = event.currentTarget.getBoundingClientRect();
        const x = (event.clientX - bounds.left) * pixelWidth / bounds.width;
        const y = (event.clientY - bounds.top) * 250 / bounds.height;
        if (!points.length || x < left || x > left + width || y < top || y > top + height) {
          setHover(undefined);
          return;
        }
        const index = Math.round((x - left) / width * (points.length - 1));
        setHover({ index, x, y });
      }}
      onPointerLeave={() => setHover(undefined)}
      onPointerCancel={() => setHover(undefined)}>
      <title>{label}</title><defs><linearGradient id={gradient} x2="0" y2="1" gradientUnits="objectBoundingBox"><stop stopColor={color} stopOpacity=".17" /><stop offset="100%" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      {grid.map(([y, value]) => <g key={y}><line x1={left} x2={left + width} y1={y} y2={y} stroke="currentColor" opacity=".1" />
        <text x={left - 12} y={y + 4} textAnchor="end" fill="currentColor" className="fill-fg-muted text-[11px]">{formatTick(value)}</text></g>)}
      {segments.map((segment, i) => <g key={i}><polygon points={`${segment[0].split(",")[0]},${top + height} ${segment.join(" ")} ${segment.at(-1)!.split(",")[0]},${top + height}`} fill={`url(#${gradient})`} /><polyline points={segment.join(" ")} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" /></g>)}
      {active && active.value !== null && <circle cx={activeX} cy={activeY} r="4" fill={color} />}
      {ticks.map(i => points[i] && <text key={i} x={xy(i)[0]} y={238} textAnchor={i === points.length - 1 ? "end" : i === 0 ? "start" : "middle"} className="fill-fg-muted text-[11px]">{points[i].date}</text>)}
    </svg>
    {active && <div role="tooltip" className="pointer-events-none absolute z-10 space-y-1 rounded-lg border border-line bg-surface-2 px-2.5 py-2 text-sm shadow-lg"
      style={{ left: tooltipLeft, top: tooltipTop, width: tooltipWidth }}>
      <p className="text-fg-muted tabular-nums">{active.date}</p>
      <p className="flex items-center gap-2 font-semibold tabular-nums">
        <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
        {activeValue}
      </p>
    </div>}
    <span className="sr-only" aria-live="polite">
      {active && hover?.y === undefined ? `${active.date}, ${activeValue}` : ""}
    </span>
    </div>
  </div>;
}
function Table({ columns, children, empty }: { columns: string[]; children: ReactNode; empty?: string }) {
  return <div className={cn(card, "overflow-x-auto")}><table className="w-full min-w-[440px] text-left text-sm">
    <thead className="text-xs text-fg-muted"><tr>{columns.map(column => <th key={column} scope="col" className="border-b border-line px-3 py-3 font-medium">{column}</th>)}</tr></thead>
    <tbody className="[&_td]:border-b [&_td]:border-line [&_td]:px-3 [&_td]:py-3 [&_tr:last-child_td]:border-b-0">{empty ?
      <tr><td colSpan={columns.length} className="h-40 text-center font-medium">{empty}</td></tr> : children}</tbody>
  </table></div>;
}
const webhookEvents = ["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "invoice.paid", "invoice.payment_failed", "refund.created", "refund.updated", "charge.dispute.created"];

export function StripePaymentsPanel({ projectId, onSetup }: { projectId: string; onSetup?: (prompt: string) => void }) {
  const endpoint = stripeProjectPath(projectId);
  const [state, setState] = useState<StripeState>();
  const [report, setReport] = useState<PaymentReport>();
  const [mode, setMode] = useState<PaymentMode>("test");
  const [days, setDays] = useState("7");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const [menu, setMenu] = useState(false);
  const [manage, setManage] = useState<"key" | "webhook" | "disconnect" | "live" | null>(null);
  const [disconnectConfirmation, setDisconnectConfirmation] = useState("");
  const [hook, setHook] = useState<{ url: string; events: string[]; active: boolean; verified: boolean }>();
  const [webhookError, setWebhookError] = useState("");
  const [webhookAttempt, setWebhookAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const connection = state?.[mode];
  const accountId = connection?.accountId;
  const canReport = Boolean(state?.canManage && accountId);
  const refresh = () => setRevision(value => value + 1);
  useEffect(() => {
    const controller = new AbortController();
    void apiClient.get<StripeState>(endpoint, { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setState(value); },
      reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [endpoint, revision]);
  useEffect(() => {
    const changed = () => setRevision(value => value + 1);
    window.addEventListener(stripeChanged, changed);
    return () => window.removeEventListener(stripeChanged, changed);
  }, []);
  useEffect(() => {
    if (!canReport) return;
    const controller = new AbortController();
    void apiClient.get<PaymentReport>(endpoint + `/report?mode=${mode}&days=${days}`, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setReport(value);
    }, reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [canReport, endpoint, mode, days, revision, accountId]);
  useEffect(() => {
    if (manage !== "webhook" || !accountId) return;
    const controller = new AbortController();
    void apiClient.get<NonNullable<typeof hook>>(endpoint + "/webhook?mode=" + mode, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setHook(value);
    }, reason => { if (!controller.signal.aborted) setWebhookError(reason.message); });
    return () => controller.abort();
  }, [endpoint, manage, mode, accountId, webhookAttempt]);

  function changeMode(value: PaymentMode) {
    setReport(undefined); setError(""); setNotice(""); setManage(null); setMenu(false); setMode(value);
  }
  async function save() {
    setBusy(true); setError(""); setNotice(""); setWebhookError("");
    try {
      if (manage === "disconnect") {
        const result = await apiClient.post<{ webhookRemoved?: boolean }>(
          endpoint + "/disconnect?mode=" + mode,
          { confirmation: disconnectConfirmation },
        );
        if (result.webhookRemoved === false) setNotice("Stripe is disconnected. Remove the old webhook from Stripe’s dashboard; the saved key could not remove it.");
        setState(previous => previous && ({ ...previous, [mode]: null })); setReport(undefined);
      }
      if (manage === "live") await apiClient.patch(endpoint + "/live", { enabled: !connection?.liveEnabled });
      if (manage === "webhook" && hook) await apiClient.put(endpoint + "/webhook", { mode, events: hook.events });
      setManage(null); refresh();
    } catch (reason) {
      if (manage === "webhook") setWebhookError((reason as Error).message);
      else setError((reason as Error).message);
    }
    finally { setBusy(false); }
  }

  return <div className="h-full overflow-y-auto px-4 py-6 @[780px]/more:px-7">
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2"><h1 className="text-xl font-semibold tracking-tight">Payments</h1>
        {connection && <span className="rounded bg-surface-3 px-1.5 py-1 text-[11px] font-medium">Self-managed Stripe</span>}</div>
      <div className="relative flex flex-wrap items-center gap-2">
        <select aria-label="Payment mode" className={selectClass} value={mode} disabled={busy} onChange={event => changeMode(event.target.value as PaymentMode)}><option value="test">Test mode</option><option value="live">Live mode</option></select>
        {connection && <Button asChild size="sm" variant="outline"><a href={`https://dashboard.stripe.com/${connection.accountId}/${mode === "test" ? "test/" : ""}dashboard`} target="_blank" rel="noreferrer">Open in Stripe <ArrowUpRight /></a></Button>}
        {connection && state?.canManage && <Button size="icon-sm" variant="outline" aria-label="Payment options" aria-expanded={menu} onClick={() => setMenu(!menu)}><Ellipsis /></Button>}
        {menu && <div className="absolute right-0 top-full z-10 mt-1 min-w-44 rounded-lg border border-line bg-surface-2 p-1 shadow-lg">
          {([["key", "Replace API key"], ["webhook", "Edit webhook"], ...(mode === "live" ? [["live", connection?.liveEnabled ? "Disable live checkout" : "Enable live checkout"]] : []), ["disconnect", "Disconnect Stripe"]] as const).map(([key, label]) => {
            const available = state?.enabled || key === "disconnect" || (key === "live" && connection?.liveEnabled);
            return <button type="button" key={key} disabled={!available}
              className={cn("block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-surface-3 disabled:opacity-50", key === "disconnect" && "text-danger-text")}
              onClick={() => { setHook(undefined); setWebhookError(""); setDisconnectConfirmation(""); setManage(key as typeof manage); setMenu(false); }}>{label}</button>;
          })}
        </div>}
      </div>
    </div>
    {error && <div role="alert" className={cn(card, "mb-4 flex flex-wrap items-center justify-between gap-3 p-3 text-sm text-danger-text")}>{error}<Button variant="outline" size="sm" onClick={() => { setError(""); refresh(); }}>Try again</Button></div>}
    {notice && <p role="status" className="mb-4 text-sm text-fg-muted">{notice}</p>}
    {!state && !error && <p role="status" className="text-sm text-fg-muted">Loading payments…</p>}
    {state?.canManage && !state.enabled && <p role="status" className={cn(card, "mb-4 p-3 text-sm text-fg-muted")}>
      Stripe setup and agent actions are disabled for this workspace. {connection && "Existing checkout and reporting are still available."}
    </p>}
    {state && (!state.canManage ? <p className="text-sm text-fg-muted">Only project owners and workspace admins can manage payments.</p> :
      !state.configured ? <p className="text-sm text-fg-muted">Stripe credential storage is unavailable in this environment.</p> :
      !state.enabled && !connection ? null :
      (!connection || manage === "key") ? <div className="max-w-xl space-y-4">
        {!connection && <div className={cn(card, "p-5")}><CreditCard className="mb-2 size-5 text-fg-muted" /><h2 className="font-semibold">Accept payments with Stripe</h2><p className="mt-1 text-sm text-fg-muted">{mode === "test" ? "Connect a Stripe sandbox to test Checkout in your project preview." : "Connect your live Stripe account when your published site is ready."}</p></div>}
        <StripeKeyForm projectId={projectId} mode={mode} key={mode} onConnected={next => { setState(next); setManage(null); }} onSkip={manage === "key" ? () => setManage(null) : undefined} />
        {mode === "test" && onSetup && <Button size="sm" variant="outline" onClick={() => onSetup(stripeSetupPrompt)}>Set up with Builder</Button>}
      </div> : <>
        {manage && <section className={cn(card, "mb-5 space-y-3 p-4")}>
          <h2 className="font-semibold">{manage === "webhook" ? "Edit Stripe webhook" : manage === "live" ? connection.liveEnabled ? "Disable live checkout?" : "Enable live checkout?" : "Disconnect Stripe?"}</h2>
          {manage === "webhook" && (hook ? <><p className="break-all text-xs text-fg-muted">{hook.url}</p>
            <p className="text-sm">{hook.verified ? "Signed events received" : hook.active ? "Waiting for signed delivery" : "Endpoint not yet configured"}</p>
            <p className="text-sm text-fg-muted">Checkout completion and delayed payment events are always included.</p>
            {webhookEvents.map(event => <label key={event} className="flex gap-2 text-sm"><input type="checkbox" checked={hook.events.includes(event)} onChange={change => setHook({ ...hook, events: change.target.checked ? [...hook.events, event] : hook.events.filter(value => value !== event) })} />{event}</label>)}
          </> : !webhookError && <p role="status" className="text-sm text-fg-muted">Loading webhook…</p>)}
          {manage === "webhook" && webhookError && <div className="space-y-2">
            <p role="alert" className="text-sm text-danger-text">{webhookError}</p>
            {!hook && <Button size="sm" variant="outline" onClick={() => { setWebhookError(""); setWebhookAttempt(value => value + 1); }}>Retry webhook</Button>}
          </div>}
          {manage === "live" && <p className="text-sm text-fg-muted">{connection.liveEnabled ? "Published Checkout will stop taking live payments." : "Live Checkout requires a public site, an account that can charge, and a signed webhook delivery. Previews stay in test mode."}</p>}
          {manage === "disconnect" && <>
            <p className="text-sm text-fg-muted">Remove the {mode} key and stop new checkouts in that mode. Existing Stripe products and transactions stay in your account.</p>
            <label className="block space-y-1 text-sm">
              <span>Type DISCONNECT to confirm</span>
              <input className="block h-9 w-full max-w-xs rounded-lg border border-line bg-surface-1 px-3"
                autoComplete="off" spellCheck={false} value={disconnectConfirmation} disabled={busy}
                onChange={event => setDisconnectConfirmation(event.target.value)} />
            </label>
          </>}
          <div className="flex gap-2"><Button size="sm" variant="outline" disabled={busy} onClick={() => setManage(null)}>Cancel</Button><Button size="sm" disabled={busy || (manage === "webhook" && !hook) || (manage === "disconnect" && disconnectConfirmation !== "DISCONNECT")} onClick={() => void save()}>{busy ? "Saving…" : manage === "disconnect" ? "Disconnect" : manage === "live" ? connection.liveEnabled ? "Disable live checkout" : "Enable live checkout" : "Save webhook"}</Button></div>
        </section>}
        <div className="mb-5 flex items-center justify-between"><h2 className="text-lg font-semibold">Dashboard</h2><Button variant="ghost" size="icon-sm" aria-label="Refresh payments" onClick={refresh}><RefreshCw /></Button></div>
        <div className={cn("mb-5 flex items-center gap-3 rounded-xl border p-3.5 text-sm", mode === "test" ? "border-orange-700/50 bg-orange-600/15 text-orange-600 dark:text-orange-400" : "border-line bg-surface-2")}>
          {mode === "test" ? <FlaskConical className="size-4 shrink-0" /> : <CreditCard className="size-4 shrink-0" />}
          <div><p className="font-semibold">{mode === "test" ? "Test mode" : connection.liveEnabled ? "Live mode" : "Live checkout disabled"}</p><p>{mode === "test" ? "In test mode you can test your checkout and make as many transactions as you like." : connection.liveEnabled ? "Published Checkout can accept real payments." : "Use Payment options to check readiness and enable live checkout."}</p></div>
        </div>
        {!report && !error && <p role="status" className="text-sm text-fg-muted">Loading Stripe activity…</p>}
        {report && <StripeReportDashboard report={report} days={days} onDays={setDays} />}
      </>)}
  </div>;
}

export function StripeReportDashboard({ report, days, onDays }: { report: PaymentReport; days: string; onDays: (days: string) => void }) {
  const [gross, setGross] = useState(false);
  const [currency, setCurrency] = useState("");
  const [statusFilter, setStatusFilter] = useState<string[]>();
  const currencies = [...new Set([...report.totals.map(total => total.currency), ...report.products.flatMap(product => product.prices.map(price => price.currency))])];
  const activeCurrency = currencies.includes(currency) ? currency : currencies[0] ?? "usd";
  const total = report.totals.find(row => row.currency === activeCurrency);
  const metric = gross ? "Gross revenue" : "Net revenue";
  const totalValue = gross ? total?.gross ?? 0 : total ? total.net : 0;
  const statuses = [...new Set(report.transactions.map(row => row.status))];
  const selected = statusFilter?.filter(status => statuses.includes(status)) ?? statuses;
  const transactions = report.transactions.filter(row => selected.includes(row.status)) ?? [];
  return <div className="space-y-6">
    <div className="grid gap-4 @[630px]/more:grid-cols-2">
      <section className={cn(card, "space-y-1.5 p-4")}><h3 className="text-sm font-medium text-fg-muted">{metric}</h3><p className="text-2xl font-semibold">{money(totalValue, activeCurrency)}</p><p className="text-xs text-fg-muted">{gross ? "Total charged" : totalValue === null ? "Net data is not available for all payments" : "After taxes, fees and refunds"}</p></section>
      <section className={cn(card, "space-y-1.5 p-4")}><h3 className="text-sm font-medium text-fg-muted">Active subscriptions</h3><p className="text-2xl font-semibold">{report.subscriptions}</p><p className="text-xs text-fg-muted">{report.customers} customers in this report</p></section>
    </div>
    <section className="space-y-2"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">{metric}</h3>
      <div className="flex flex-wrap items-center gap-2">
        {currencies.length > 1 && <select aria-label="Reporting currency" value={activeCurrency} onChange={event => setCurrency(event.target.value)} className={selectClass}>{currencies.map(code => <option key={code} value={code}>{code.toUpperCase()}</option>)}</select>}
        <div role="group" aria-label="Revenue view" className="flex overflow-hidden rounded-lg border border-line">{["Net", "Gross"].map((label, i) => <button type="button" key={label} aria-pressed={gross === Boolean(i)} className="h-7 px-2 text-xs font-medium aria-pressed:bg-surface-3" onClick={() => setGross(Boolean(i))}>{label}</button>)}</div>
        <select aria-label="Time period" value={days} className={selectClass} onChange={event => onDays(event.target.value)}>{[7, 30, 90].map(period => <option key={period} value={period}>Last {period} days</option>)}</select>
      </div></div><Chart label={metric} points={report.points.map(point => { const amount = point.totals.find(row => row.currency === activeCurrency); return { date: point.date, value: gross ? amount?.gross ?? 0 : amount ? amount.net : 0 }; })} color="#2463ff" format={value => money(value, activeCurrency)} formatTick={value => money(value, activeCurrency, true)} /></section>
    <section className="space-y-2"><h3 className="text-sm font-semibold">Paid transactions</h3><Chart label="Paid transactions" points={report.points.map(point => ({ date: point.date, value: point.paid }))} color="#813cf6" counts format={value => String(Math.round(value))} /></section>
    <section className="space-y-2"><div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">Recent transactions</h3>
      {statuses.length > 0 && <details className="relative"><summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg border border-line px-3 py-1 text-xs font-medium">Status ({selected.length}/{statuses.length}) <ChevronDown className="size-3" /></summary>
        <div className="absolute right-0 z-10 mt-1 min-w-36 space-y-1 rounded-lg border border-line bg-surface-2 p-2 shadow-lg">{statuses.map(status => <label key={status} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={selected.includes(status)} onChange={event => setStatusFilter(event.target.checked ? [...selected, status] : selected.filter(item => item !== status))} />{status}</label>)}</div></details>}</div>
      <Table columns={["Products", "Email", "Amount", "Status", "Date"]} empty={transactions.length ? undefined : report.transactions.length ? "No transactions match this filter" : "No transactions yet"}>
        {transactions.map(row => <tr key={row.id} className="hover:bg-surface-3/50"><td className="font-semibold">{row.product}</td><td className="max-w-36 truncate text-fg-muted" title={row.email}>{row.email || "—"}</td><td className="whitespace-nowrap font-medium">{money(row.amount, row.currency)}</td><td><Status positive={row.status === "Succeeded"}>{row.status}</Status></td><td className="whitespace-nowrap text-fg-muted">{row.date}</td></tr>)}
      </Table></section>
    <section className="space-y-2"><h3 className="text-sm font-semibold">Recent adjustments</h3><Table columns={["Action", "Amount", "Reason", "Status", "Date"]} empty={report.adjustments.length ? undefined : "No adjustments yet"}>
      {report.adjustments.map(row => <tr key={row.id}><td>Refund</td><td>{money(row.amount, row.currency)}</td><td>{row.reason}</td><td><Status>{row.status}</Status></td><td>{row.date}</td></tr>)}
    </Table></section>
    <section className="space-y-2"><h3 className="text-sm font-semibold">Products</h3><Table columns={["Name", "Price", "Status", "Tax code"]} empty={report.products.length ? undefined : "No products yet"}>
      {report.products.map(product => <tr key={product.id}><td><p className="font-semibold">{product.name}</p><p className="text-xs text-fg-muted">{product.description}</p></td><td>{product.prices.length ? product.prices.map(price => <p key={price.id}>{money(price.amount, price.currency)}{price.interval ? " / " + price.interval : ""}{!price.active && " (inactive)"}</p>) : "—"}</td><td><Status positive={product.active}>{product.active ? "Active" : "Inactive"}</Status></td><td className="text-fg-muted">{product.taxCode || "—"}</td></tr>)}
    </Table></section>
    {report.truncated && <p className="text-xs text-fg-muted">This report reached its display limit. Open Stripe for the full activity.</p>}
  </div>;
}
