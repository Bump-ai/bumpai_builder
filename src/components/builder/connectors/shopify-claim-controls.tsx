"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiClient } from "@/lib/api/client";
import { shopifyChanged, type ShopifyClaimStatus } from "@/lib/builder/shopify";

/** A claim is completed by Shopify; Bump confirms the connection only after merchant OAuth. */
export function ShopifyClaimControls({ endpoint, onConnect }: { endpoint: string; onConnect?: () => void }) {
  const [stage, setStage] = useState<'waiting' | 'delayed' | 'failed' | 'connected'>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (stage !== 'waiting') return;
    const controller = new AbortController();
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const result = await apiClient.get<ShopifyClaimStatus>(endpoint + '/claim-status', { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (result.status === 'connected') { setStage('connected'); window.dispatchEvent(new Event(shopifyChanged)); return; }
        if (result.status === 'verification_failed') { setStage('failed'); return; }
        if (Date.now() - started >= 60_000) { setStage('delayed'); return; }
        timer = setTimeout(check, 5000);
      } catch { if (!controller.signal.aborted) setStage('failed'); }
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [endpoint, stage]);

  async function openShopify(action: 'claim' | 'native-preview') {
    const popup = window.open('about:blank', '_blank');
    if (!popup) { setError('Allow popups to open Shopify, then try again.'); return; }
    popup.opener = null;
    setBusy(true); setError('');
    try {
      const { url } = await apiClient.post<{ url: string }>(endpoint + '/' + action, {});
      popup.location.replace(url);
      if (action === 'claim') setStage('waiting');
    } catch (reason) { popup.close(); setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  const connect = () => { setStage(undefined); onConnect?.(); };
  return <div className="space-y-2">
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={busy} onClick={() => void openShopify('claim')}>Claim store on Shopify</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void openShopify('native-preview')}>Preview on Shopify</Button>
      {onConnect && <Button size="sm" variant="outline" disabled={busy} onClick={connect}>Connect my Shopify account</Button>}
    </div>
    <p className="text-xs text-fg-muted">Shopify preview opens its own storefront. It does not unlock the Bump preview or checkout.</p>
    <p className="text-xs text-fg-muted">Opening the claim link may immediately save the store to your signed-in Shopify account. Connect that account to Bump afterward.</p>
    {error && <p role="alert" className="text-xs text-danger-text">{error}</p>}
    <Dialog open={Boolean(stage)} onOpenChange={open => { if (!open) setStage(undefined); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{stage === 'delayed' ? 'Taking longer than expected' : stage === 'connected' ? 'Shopify store connected' : stage === 'failed' ? 'Verification failed' : 'Waiting for your store claim'}</DialogTitle>
          <DialogDescription>{stage === 'connected' ? 'Your Shopify account is connected. You can continue working with the saved catalog.'
            : stage === 'failed' ? 'We could not verify this preview store. It may have been claimed, expired, or temporarily unavailable. If you claimed it, connect your Shopify account to verify access.'
            : stage === 'delayed' ? 'Your claim is not confirmed yet. Finish the claim in Shopify, then connect your Shopify account. Your saved products stay in Shopify.'
            : 'Complete the claim in the Shopify tab. We will check here automatically. Then connect your Shopify account to finish setup.'}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setStage(undefined)}>Close</Button>
          {(stage === 'delayed' || stage === 'failed') && <Button variant="outline" onClick={() => setStage('waiting')}>{stage === 'failed' ? 'Try again' : 'Check again'}</Button>}
          {stage !== 'connected' && onConnect && <Button onClick={connect}>I’ve claimed the store</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
