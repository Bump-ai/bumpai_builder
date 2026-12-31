"use client";

import * as React from "react";
import { Check, Hammer, Loader2, RotateCcw, TriangleAlert, Wifi, Wrench } from "lucide-react";
import type { BuilderPodStatus, BuilderPreviewMode, PreviewDevice } from "@/types";
import type { EmulatorState } from "@/lib/builder/emulator-state";
import { cn } from "@/lib/utils";
import { PreviewFrame } from "./preview-frame";
import { PreviewToolbar, type PreviewToolsProps } from "./preview-toolbar";

type PreviewHealth = "idle" | "checking" | "healthy" | "unhealthy";
const DEVICE_FRAME: Record<PreviewDevice, string> = {
  desktop: "h-full w-full",
  tablet: "aspect-[768/1024] w-[min(100cqw,75cqh,768px)]",
  mobile: "aspect-[375/812] w-[min(100cqw,46.1823cqh,375px)]",
};

export function Emulator({ device, previewUrl, fallbackPreviewUrl, previewDocument, route = "/",
  onRouteChange, onRoutesChange, state = "idle", error, previewMode = "none", podStatus = "stopped", tools, builderInset,
}: {
  device: PreviewDevice; previewUrl?: string | null; fallbackPreviewUrl?: string | null;
  previewDocument?: string | null; route?: string; onRouteChange?: (route: string) => void;
  onRoutesChange?: (routes: string[]) => void; state?: EmulatorState; error?: string | null;
  previewMode?: BuilderPreviewMode; podStatus?: BuilderPodStatus;
  tools?: PreviewToolsProps;
  builderInset?: "split" | "full";
}) {
  const [frame, setFrame] = React.useState<HTMLIFrameElement | null>(null);
  const [health, setHealth] = React.useState<Record<string, boolean | null>>({});
  const onReady = React.useCallback((url: string, ready: boolean | null) => {
    setHealth(current => current[url] === ready ? current : { ...current, [url]: ready });
  }, []);
  const targetReady = Boolean(previewDocument || (previewUrl && health[previewUrl]));
  const livePreparing = previewMode === "live" && Boolean(previewUrl) && !targetReady;
  const staticUrl = previewMode === "live" ? fallbackPreviewUrl : previewUrl;
  const showingFallback = livePreparing && Boolean(staticUrl);
  const visibleReady = targetReady || Boolean(showingFallback && staticUrl && health[staticUrl]);
  const hasSource = Boolean(previewDocument || previewUrl || staticUrl);
  const effectiveState = hasSource && !visibleReady ? "preparing" : state;
  const previewHealth: PreviewHealth = targetReady ? "healthy" : previewUrl && health[previewUrl] === false ? "unhealthy" : hasSource ? "checking" : "idle";
  const covered = !visibleReady;
  // Build/chat/publish progress is already shown in chat. A healthy live app
  // updates through HMR; those events do not mean its frame is being reloaded.
  const badge = visibleReady && livePreparing;
  return <div data-emulator-state={effectiveState} data-preview-health={previewHealth}
    data-preview-mode={previewMode} data-preview-source={showingFallback ? "static-fallback" : previewMode}
    data-pod-status={podStatus} className={cn("grid size-full place-items-center overflow-auto bg-surface-2/50",
      device !== "desktop" && "[container-type:size]",
      builderInset && device === "desktop" ? "p-2 pt-0" : "p-4 sm:p-6",
      builderInset === "split" && device === "desktop" && "lg:pl-0")}>
    <div className={cn("relative min-h-0 min-w-0 overflow-hidden rounded-lg border border-line bg-surface-1 shadow-card",
      builderInset && device === "desktop" && "rounded-xl", DEVICE_FRAME[device])}>
      {previewDocument ? <iframe ref={setFrame} srcDoc={tools?.mock ? previewDocument.replace(/<\/head>/i, '<script defer src="/preview-interactions.js"></script></head>') : previewDocument} title="App preview" className="size-full border-0 bg-white"
        sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals" /> : <>
        {staticUrl && (previewMode !== "live" || !targetReady) && <PreviewFrame key={staticUrl} url={staticUrl}
          route={route} visible={true} saved onReady={onReady} onRouteChange={onRouteChange} onRoutesChange={onRoutesChange} onFrame={tools ? setFrame : undefined} />}
        {previewMode === "live" && previewUrl && <PreviewFrame key={previewUrl} url={previewUrl}
          route={route} visible={targetReady} saved={false} onReady={onReady} onRouteChange={onRouteChange} onRoutesChange={onRoutesChange} onFrame={tools ? setFrame : undefined} />}
      </>}
      {tools && <PreviewToolbar {...tools} frame={frame} route={route} onNavigate={onRouteChange} active={tools.active && visibleReady} />}
      {covered && <div className="absolute inset-0 z-20 bg-surface-1"><Overlay state={effectiveState} error={error} previewHealth={previewHealth} /></div>}
      {badge && <div className="pointer-events-none absolute right-3 top-3 z-10 flex items-center gap-2 rounded-full border border-line bg-surface-1/90 px-3 py-1.5 text-xs font-medium text-fg shadow-card backdrop-blur-md">
        <Loader2 className="size-3.5 motion-safe:animate-spin" />
        Preparing live preview…
      </div>}
    </div>
  </div>;
}

function Overlay({
  state,
  error,
  previewHealth,
}: {
  state: EmulatorState;
  error?: string | null;
  previewHealth: PreviewHealth;
}) {
  const map: Record<EmulatorState, { icon: React.ReactNode; title: string; description: string }> = {
    idle: {
      icon: <span className="builder-draft-page"><span className="builder-draft-page-rule" /></span>,
      title: "Ready to build",
      description: "Describe your app in chat to see its first preview here.",
    },
    initializing: {
      icon: <Loader2 className="motion-safe:animate-spin" />,
      title: "Making room for your idea",
      description: "Bump is setting things up. Your preview will appear here automatically.",
    },
    connecting: {
      icon: <Wifi className="motion-safe:animate-pulse" />,
      title: "Connecting your preview",
      description: "We're getting your workspace ready so you can see your app come to life.",
    },
    generating: {
      icon: <Loader2 className="motion-safe:animate-spin" />,
      title: "Your app is taking shape",
      description: "Bump is turning your instructions into a working app. Follow along in chat while we build.",
    },
    building: {
      icon: <Hammer className="motion-safe:animate-pulse" />,
      title: "Bringing it all together",
      description: "We're checking your latest changes. Your preview will update as soon as they're ready.",
    },
    fixing: {
      icon: <Wrench className="motion-safe:animate-pulse" />,
      title: "Working through the details",
      description: "Bump is fixing a build issue. You can follow the progress in chat.",
    },
    preparing: {
      icon: <Loader2 className="motion-safe:animate-spin" />,
      title: "Waiting for preview",
      description:
        previewHealth === "unhealthy"
          ? "Your preview is taking a little longer. Bump will reconnect automatically."
          : "Bump is getting your app ready. Your preview will appear here automatically.",
    },
    restoring: {
      icon: <RotateCcw className="motion-safe:animate-spin" />,
      title: "Restoring checkpoint…",
      description: "We're bringing back the version you selected. Your preview will refresh when it's ready.",
    },
    ready: {
      icon: <Check />,
      title: "Preview ready",
      description: "Your application preview is ready.",
    },
    error: {
      icon: <TriangleAlert />,
      title: "Preview failed",
      description: error || "Something went wrong loading the preview.",
    },
  };
  const presentation = map[state];
  return (
    <div className="size-full overflow-y-auto bg-canvas bg-[radial-gradient(ellipse_at_50%_40%,hsl(var(--brand)/0.07),transparent_65%)]">
      <div className="flex min-h-full flex-col items-center justify-center px-6 py-8 text-center">
        <div aria-hidden="true" className={cn("mb-6 grid place-items-center [@media(max-height:360px)]:hidden",
          state === "error" ? "text-danger-text" : "text-brand-text", "[&_svg]:size-8")}>
          {presentation.icon}
        </div>
        <div role={state === "error" ? "alert" : "status"} aria-atomic="true" className="max-w-xs">
          <h2 className="text-xl font-semibold tracking-tight text-fg sm:text-2xl">{presentation.title}</h2>
          <p className="mx-auto mt-2 max-w-64 break-words text-sm leading-6 text-fg-muted">{presentation.description}</p>
          {state === "error" && <p className="mt-3 text-xs text-fg-subtle">Check the chat for details.</p>}
        </div>
      </div>
    </div>
  );
}
