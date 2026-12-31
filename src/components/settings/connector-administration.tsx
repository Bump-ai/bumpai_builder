"use client";

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { apiClient } from '@/lib/api/client';
import { setWorkspaceSupabaseEnabled } from '@/lib/api/supabase';
import { stripeChanged, stripeWorkspacePath } from '@/lib/builder/stripe-payments';
import { shopifyChanged, shopifyWorkspacePath } from '@/lib/builder/shopify';
import { ShopifyWorkspaceApps } from '@/components/builder/connectors/shopify-workspace-apps';
import { creationPolicies, governedConnectors, connectorNames, policyLabels, type CreationPolicy, type GovernedConnector, type AdministrationState } from '@/lib/builder/connector-administration';

const switches = ['stripe', 'shopify', 'supabase'] as const;
type SwitchId = typeof switches[number];
type State = AdministrationState & { name: string; canManage: boolean; paid: boolean; enabled: Record<SwitchId, boolean>; blocked: GovernedConnector[] };
const selectStyle = 'rounded-md border border-line bg-surface-1 px-2 py-1.5 text-sm disabled:opacity-60';

export function ConnectorAdministration({ workspaceId, filter }: { workspaceId: string; filter: string }) {
  const url = '/api/workspaces/' + encodeURIComponent(workspaceId) + '/connectors/administration';
  const [state, setState] = useState<State>();
  const [selected, setSelected] = useState<GovernedConnector[]>([]);
  const [policy, setPolicy] = useState<CreationPolicy>('admins');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  useEffect(() => {
    let current = true;
    void apiClient.get<State>(url).then(value => { if (current) setState(value); }, cause => { if (current) setError(cause.message); });
    return () => { current = false; };
  }, [url]);
  const all = filter === 'all' || !Object.hasOwn(connectorNames, filter);
  const policies = governedConnectors.filter(id => all || id === filter);
  const visibleSwitches = switches.filter(id => all || id === filter);
  const shopifyEndpoint = shopifyWorkspacePath(workspaceId);
  const showShopify = visibleSwitches.includes('shopify') && Boolean(state?.enabled.shopify && state.canManage);
  const [merchantSetup, setMerchantSetup] = useState(false);
  useEffect(() => {
    if (!showShopify) return;
    const controller = new AbortController();
    void apiClient.get<{ configured: boolean; merchantApps?: boolean }>(shopifyEndpoint, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setMerchantSetup(Boolean(value.configured && value.merchantApps));
    }, () => {});
    return () => controller.abort();
  }, [shopifyEndpoint, showShopify]);
  const editable = state?.canManage && state.team && !busy;
  const settings = '/settings/connectors?workspace=' + encodeURIComponent(workspaceId);
  async function update(ids: GovernedConnector[], value: CreationPolicy) {
    setError(''); setStatus(''); setBusy(true);
    try {
      const next = await apiClient.patch<State>(url, { connectors: ids, policy: value });
      setState(next);
      setSelected(previous => previous.filter(id => !ids.includes(id) || next.blocked.includes(id)));
      const count = ids.length - next.blocked.length;
      if (count) setStatus('Updated ' + count + (count === 1 ? ' connector.' : ' connectors.'));
      if (next.blocked.length) setError('Delete existing connections before choosing No one for ' + next.blocked.map(id => connectorNames[id]).join(', ') + '.');
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function toggle(id: SwitchId, enabled: boolean) {
    setError(''); setStatus(''); setBusy(true);
    try {
      if (id === 'supabase') await setWorkspaceSupabaseEnabled(workspaceId, enabled);
      else {
        await apiClient.patch((id === 'stripe' ? stripeWorkspacePath : shopifyWorkspacePath)(workspaceId), { enabled });
        window.dispatchEvent(new Event(id === 'stripe' ? stripeChanged : shopifyChanged));
      }
      setState(previous => previous && ({ ...previous, enabled: { ...previous.enabled, [id]: enabled } }));
      setStatus(connectorNames[id] + (enabled ? ' enabled.' : ' disabled.'));
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="mt-6 space-y-5 text-sm" aria-label="Connector administration">
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg font-semibold">{all ? 'Workspace administration' : connectorNames[filter as keyof typeof connectorNames]}</h2>
      <Link className="underline" href={settings + (all ? '' : '&admin=all')}>{all ? 'Connection settings' : 'All connectors'}</Link></div>
    {error && <p role="alert" className="text-danger-text">{error}</p>}
    {status && <p role="status">{status}</p>}
    {!state && !error && <p>Loading workspace administration…</p>}
    {state && <>
      {!!policies.length && <section className="space-y-3"><h3 className="font-semibold">Connection creation</h3>
        <p className="text-fg-muted">Choose who can create connections in {state.name}. Members keep access to connections already shared with them.</p>
        {!state.team && <p>Custom availability requires the Team plan. {state.canManage && <Link className="underline" href={'/settings/billing?workspace=' + workspaceId}>View plans</Link>}</p>}
        <div className="overflow-x-auto rounded-xl border border-line"><table className="w-full text-left"><thead className="bg-surface-2"><tr>
          <th className="w-10 p-3"><input aria-label="Select all connectors" type="checkbox" disabled={!editable} checked={policies.every(id => selected.includes(id))} onChange={event => setSelected(event.target.checked ? [...policies] : [])}/></th>
          <th>Connector</th><th className="p-3">Who can create connections</th></tr></thead><tbody>
          {policies.map(id => <tr key={id} className="border-t border-line"><td className="p-3"><input type="checkbox" aria-label={'Select ' + connectorNames[id]} disabled={!editable} checked={selected.includes(id)} onChange={event => setSelected(event.target.checked ? [...selected, id] : selected.filter(item => item !== id))}/></td>
            <td className="py-3 font-medium">{connectorNames[id]} {state.policies[id].inUse && <span className="ml-1 text-xs text-fg-muted">Connected</span>}</td>
            <td className="p-3"><select className={selectStyle} disabled={!editable} aria-label={connectorNames[id] + ' availability'} value={state.policies[id].policy} onChange={event => void update([id], event.target.value as CreationPolicy)}>{creationPolicies.map(value => <option key={value} value={value}>{policyLabels[value]}</option>)}</select></td></tr>)}
        </tbody></table></div>
        {!!selected.length && <div className="flex items-center gap-3"><select aria-label="Availability for selected connectors" className={selectStyle} value={policy} onChange={event => setPolicy(event.target.value as CreationPolicy)}>{creationPolicies.map(value => <option key={value} value={value}>{policyLabels[value]}</option>)}</select><Button disabled={!editable} size="sm" onClick={() => void update(selected, policy)}>Update ({selected.length})</Button></div>}
      </section>}
      {!!visibleSwitches.length && <section className="space-y-2"><h3 className="font-semibold">Workspace availability</h3><div className="divide-y divide-line rounded-xl border border-line">{visibleSwitches.map(id => <div key={id} className="flex items-center justify-between gap-3 p-3">
        <div><p className="font-medium">{connectorNames[id]}</p><p className="text-xs text-fg-muted">{id === 'supabase' && !state.paid ? 'A paid plan is required to change this setting.' : state.enabled[id] ? 'Enabled' : 'Disabled'}</p></div>
        <Switch aria-label={'Enable ' + connectorNames[id]} checked={state.enabled[id]} disabled={busy || !state.canManage || (id === 'supabase' && !state.paid)} onCheckedChange={enabled => void toggle(id, enabled)} /></div>)}</div></section>}
      {showShopify && merchantSetup && <ShopifyWorkspaceApps endpoint={shopifyEndpoint + '/apps'} />}
      {(all || filter === 'database') && <div className="flex justify-between rounded-xl border border-line p-3"><span>Bump AI Database</span><span className="text-fg-muted">Built in</span></div>}
    </>}
  </section>;
}
