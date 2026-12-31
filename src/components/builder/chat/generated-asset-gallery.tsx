"use client";

import * as React from "react";
import { ChevronRight, Eye, Image as ImageIcon, Loader2, X } from "lucide-react";
import type { GeneratedAsset, GeneratedAssetBatch } from "@/types";
import { authenticatedBuilderFetch } from "@/lib/api/authenticated-fetch";

export function GeneratedAssetGallery({
  assets = [],
  batch,
  variant = "chat",
  onOpenDetails,
}: {
  assets?: GeneratedAsset[];
  batch?: GeneratedAssetBatch;
  variant?: "chat" | "preview";
  onOpenDetails?: () => void;
}) {
  const [selected, setSelected] = React.useState<GeneratedAsset | null>(null);
  const [expanded, setExpanded] = React.useState(false);
  const readyAssets = assets.filter((asset) => asset.status === "ready" && asset.url);
  const generating = batch
    ? batch.status === "generating" || batch.status === "queued"
    : assets.some((asset) => asset.status === "generating" || asset.status === "queued");
  const buildAsset = batch?.origin === "build" || assets.some((asset) => asset.origin === "build");
  const spotlight = generating && variant === "chat";
  const latestAsset = readyAssets[readyAssets.length - 1];
  const visibleAssets = readyAssets.slice(0, readyAssets.length > 6 ? 5 : 6);
  const hiddenCount = Math.max(0, readyAssets.length - visibleAssets.length);
  const displayedAssets = expanded ? readyAssets : visibleAssets;
  if (!batch && readyAssets.length === 0) return null;

  return (
    <section aria-label="Generated images" className={variant === "preview" ? "mx-auto w-full max-w-3xl rounded-2xl border border-line bg-surface-2" : "w-full overflow-hidden rounded-2xl border border-line bg-surface-1"}>
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        {generating ? <Loader2 className="size-4 animate-spin text-brand" /> : <ImageIcon className="size-4 text-fg-subtle" />}
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-fg">{generating ? buildAsset ? "Creating your app’s images" : "Generating images" : readyAssets.length === 1 ? "Generated image" : `Generated images (${readyAssets.length})`}</div>
          <div className="text-xs text-fg-muted" role="status" aria-live="polite">
            {generating
              ? buildAsset ? batch?.total && batch.total > 1 ? `${readyAssets.length} of ${batch.total} images ready` : `${readyAssets.length} ${readyAssets.length === 1 ? "image" : "images"} ready · Building your app…` : `${batch?.completed || readyAssets.length} of ${batch?.total || assets[0]?.total || "several"} ready`
              : buildAsset ? "Added to the live project" : "Added to your plan"}
          </div>
        </div>
        {onOpenDetails && <button type="button" onClick={onOpenDetails} aria-label="Open image details" className="rounded-md p-1 text-fg-subtle hover:text-fg"><ChevronRight className="size-4" /></button>}
      </div>

      {spotlight && latestAsset ? (
        <div className="p-3">
          <button type="button" onClick={() => setSelected(latestAsset)} aria-label={`Preview ${latestAsset.title}`} className="block w-full overflow-hidden rounded-xl border border-line bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
            <GeneratedAssetImage key={latestAsset.id} asset={latestAsset} wide />
          </button>
          <p className="mt-2 truncate text-xs text-fg-muted">{latestAsset.title}</p>
        </div>
      ) : readyAssets.length > 0 ? (
          <div className={variant === "preview" ? "grid grid-cols-3 gap-3 p-4" : "grid grid-cols-3 gap-2 p-2"}>
          {displayedAssets.map((asset) => (
            <button key={asset.id} type="button" onClick={() => setSelected(asset)} aria-label={`Preview ${asset.title}`} className="group relative overflow-hidden rounded-xl border border-line bg-surface-2 text-left transition hover:border-brand/60">
              <GeneratedAssetImage asset={asset} />
              <span className="absolute inset-x-0 bottom-0 flex items-center gap-2 bg-black/60 px-3 py-2 text-xs text-white opacity-0 transition group-hover:opacity-100">
                <Eye className="size-3.5" /> {asset.title}
              </span>
            </button>
          ))}
          {hiddenCount > 0 && !expanded && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="relative grid aspect-square place-items-center overflow-hidden rounded-xl border border-line bg-surface-3 text-sm font-semibold text-fg transition hover:border-brand/60"
              aria-label={`View ${hiddenCount} more generated images`}
            >
              <GeneratedAssetImage asset={readyAssets[visibleAssets.length]} />
              <span className="absolute inset-0 grid place-items-center bg-black/60 text-white">+{hiddenCount} more</span>
            </button>
          )}
          {generating && <div className="grid aspect-square place-items-center rounded-xl border border-dashed border-brand/40 bg-brand/5 text-xs text-fg-muted">Next image is generating…</div>}
        </div>
      ) : (
        <div className="grid aspect-video place-items-center p-6 text-center text-sm text-fg-muted">{generating ? "Preparing the first image…" : batch?.status === "cancelled" ? "Image generation stopped." : "No images were generated."}</div>
      )}

      <div className="flex items-center justify-between border-t border-line px-3 py-2.5 text-xs text-fg-muted">
        <span>{batch?.status === "failed" || batch?.error ? batch.error || "Some images could not be generated." : batch?.status === "cancelled" ? "Generation stopped. Completed images are saved." : buildAsset ? generating ? "New images appear here as they’re ready." : "Images added to your project." : "Images will be available during Build."}</span>
        {readyAssets.length > 0 && (
          <span className="flex items-center gap-2">
            {expanded && hiddenCount > 0 && (onOpenDetails || generating) && (
              <button type="button" onClick={() => setExpanded(false)} className="text-fg-muted underline-offset-2 hover:text-fg hover:underline">
                Show fewer
              </button>
            )}
          </span>
        )}
      </div>

      {readyAssets.length > 0 && !generating && (
        <div className="flex items-center gap-2 border-t border-line px-3 py-2.5">
          <button
            type="button"
            onClick={onOpenDetails || (() => hiddenCount > 0 ? setExpanded(value => !value) : setSelected(readyAssets[0]))}
            className="flex-1 rounded-full border border-line px-3 py-2 text-xs font-medium text-fg-muted transition-colors hover:border-brand/50 hover:text-fg disabled:cursor-default disabled:opacity-60"
          >
            {onOpenDetails ? "Details" : hiddenCount > 0 ? expanded ? "Show fewer" : "View all images" : "Preview image"}
          </button>
          <button
            type="button"
            disabled
            className="flex-1 inline-flex items-center justify-center gap-1 rounded-full bg-brand/10 px-3 py-2 text-xs font-medium text-brand-text disabled:cursor-default"
          >
            <Eye className="size-3.5" /> Previewing
          </button>
        </div>
      )}

      {selected && (
        <div role="dialog" aria-label={selected.title} className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4" onClick={() => setSelected(null)}>
          <div className="relative max-h-[90vh] max-w-4xl overflow-hidden rounded-2xl border border-line bg-surface-1 p-2 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <button type="button" aria-label="Close image preview" onClick={() => setSelected(null)} className="absolute right-3 top-3 z-10 grid size-8 place-items-center rounded-full bg-black/60 text-white"><X className="size-4" /></button>
            <GeneratedAssetImage asset={selected} large />
            <div className="px-2 pb-1 pt-3 text-sm font-medium text-fg">{selected.title}</div>
          </div>
        </div>
      )}
    </section>
  );
}

function GeneratedAssetImage({ asset, large = false, wide = false }: { asset: GeneratedAsset; large?: boolean; wide?: boolean }) {
  const [src, setSrc] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setSrc(null);
    setFailed(false);

    const url = asset.url;
    if (!url || asset.status !== "ready") return () => undefined;

    void (async () => {
      try {
        const response = await authenticatedBuilderFetch(url);
        if (!response.ok) throw new Error(`Image request failed (${response.status})`);
        const blob = await response.blob();
        objectUrl = URL.createObjectURL(blob);
        if (!cancelled) setSrc(objectUrl);
        else URL.revokeObjectURL(objectUrl);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [asset.id, asset.status, asset.url]);

  const className = large
    ? "max-h-[82vh] max-w-full rounded-xl object-contain"
    : wide ? "aspect-video w-full object-cover" : "aspect-square w-full object-cover";
  if (src) return <img src={src} alt={asset.altText || asset.title} className={className} />;
  return (
    <div className={`${large ? "grid min-h-48 min-w-64" : wide ? "grid aspect-video w-full" : "grid aspect-square w-full"} place-items-center bg-surface-2 text-center text-xs text-fg-muted`} role="img" aria-label={asset.altText || asset.title}>
      {failed ? "Image unavailable" : <Loader2 className="size-5 animate-spin text-brand" />}
    </div>
  );
}
