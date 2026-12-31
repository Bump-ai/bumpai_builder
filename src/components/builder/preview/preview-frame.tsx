"use client";

import * as React from "react";
import { normalizePreviewRoute, previewUrlForRoute, sortPreviewRoutes } from "@/lib/builder-routes";

/** Readiness requires a message from the exact preview window and origin.
 * Saved pages can also confirm rendering through the platform-injected script. */
export function PreviewFrame({ url, route, visible, saved, onReady, onRouteChange, onRoutesChange, onFrame }: {
  url: string;
  route: string;
  visible: boolean;
  saved: boolean;
  onReady: (url: string, ready: boolean | null) => void;
  onRouteChange?: (route: string) => void;
  onRoutesChange?: (routes: string[]) => void;
  onFrame?: (frame: HTMLIFrameElement | null) => void;
}) {
  const frame = React.useRef<HTMLIFrameElement>(null);
  const loaded = React.useRef(false);
  const requestBridge = React.useRef<() => void>(() => {});
  const currentRoute = React.useRef(route);
  currentRoute.current = route;
  const attachFrame = React.useCallback((node: HTMLIFrameElement | null) => {
    frame.current = node;
    loaded.current = false;
  }, []);
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (!visible || !onFrame) return;
    onFrame(frame.current);
    return () => onFrame(null);
  }, [attempt, visible, onFrame]);
  const [src, setSrc] = React.useState(() => previewUrlForRoute(url, route));
  const reported = React.useRef<string | null>(null);
  const armWatchdog = React.useRef<(delay: number) => void>(() => {});
  const callbacks = React.useRef({ onReady, onRouteChange, onRoutesChange, visible });
  callbacks.current = { onReady, onRouteChange, onRoutesChange, visible };
  const origin = new URL(url).origin;

  React.useEffect(() => {
    let ready = false;
    callbacks.current.onReady(url, null);
    let retry: number | undefined;
    const scheduleRetry = (delay: number) => {
      window.clearTimeout(retry);
      if (ready) return;
      retry = window.setTimeout(() => {
        callbacks.current.onReady(url, false);
        setAttempt(value => value + 1);
      }, delay);
    };
    armWatchdog.current = scheduleRetry;
    // Cold assets and session restoration must finish before retrying. Starting
    // an eight-second remount loop at navigation can prevent readiness forever.
    scheduleRetry(60_000);
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== origin) return;
      const data = event.data;
      const reportsRoute = data?.source === "bump-preview" && data.type === "bump:preview-state" && typeof data.route === "string";
      const savedRendered = saved && data?.source === "bump-preview" && data.type === "bump:preview-rendered";
      if (!reportsRoute && !savedRendered) return;
      if (!ready) {
        ready = true;
        window.clearTimeout(retry);
        callbacks.current.onReady(url, true);
      }
      if (!reportsRoute) return;
      reported.current = normalizePreviewRoute(data.route);
      if (callbacks.current.visible) {
        callbacks.current.onRouteChange?.(reported.current);
        if (Array.isArray(data.routes)) callbacks.current.onRoutesChange?.(sortPreviewRoutes(data.routes.filter((r: unknown) => typeof r === "string")));
      }
    };
    window.addEventListener("message", receive);
    requestBridge.current = () => {
      if (!loaded.current) return;
      const target = frame.current?.contentWindow;
      target?.postMessage({ source: "bump-builder", type: "bump:preview-request-state" }, origin);
      target?.postMessage({ source: "bump-builder", type: "bump:preview-navigate", route: normalizePreviewRoute(currentRoute.current) }, origin);
      if (saved) target?.postMessage({ source: "bump-builder", type: "bump:preview-request-rendered" }, origin);
    };
    // A cached iframe can load before this passive effect installs its listener.
    // Request a fresh acknowledgement after listening; never rely on one event.
    requestBridge.current();
    return () => { requestBridge.current = () => {}; armWatchdog.current = () => {}; window.clearTimeout(retry); window.removeEventListener("message", receive); };
  }, [url, origin, attempt, saved]);

  React.useEffect(() => {
    const normalized = normalizePreviewRoute(route);
    if (reported.current === normalized) return;
    if (!loaded.current) return; // onLoad will request the latest route.
    frame.current?.contentWindow?.postMessage({ source: "bump-builder", type: "bump:preview-navigate", route: normalized }, origin);
    const timer = window.setTimeout(() => {
      if (reported.current !== normalized) setSrc(previewUrlForRoute(url, normalized));
    }, 600);
    return () => window.clearTimeout(timer);
  }, [route, url, origin]);

  return <iframe key={attempt} ref={attachFrame} src={src ?? undefined}
    title={visible ? "App preview" : "Preparing live preview"}
    aria-hidden={!visible} tabIndex={visible ? undefined : -1}
    onLoad={() => {
      loaded.current = true;
      armWatchdog.current(30_000);
      requestBridge.current();
    }}
    onError={() => callbacks.current.onReady(url, false)}
    className={`absolute inset-0 size-full border-0 bg-white ${visible ? "" : "pointer-events-none opacity-0"}`}
    sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals" />;
}
