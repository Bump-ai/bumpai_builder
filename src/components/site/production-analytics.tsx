"use client";

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";

const preference = "bump-analytics-consent";
const adPreference = "bump-ads-measurement";
const preferenceChanged = "bump-analytics-consent-changed";
const adClickFields = ["gclid", "gbraid", "wbraid"] as const;
type CookieMode = "pending" | "opt-in" | "opt-out" | "off";
type CookieSettings = { mode: CookieMode; adMeasurement: boolean };
const CookieModeContext = createContext<CookieSettings>({ mode: "pending", adMeasurement: false });
const sections = new Set(["about", "affiliates", "billing", "blog", "contact", "dashboard", "docs", "my-tickets", "pricing", "privacy", "projects", "settings", "support", "terms", "welcome", "workspaces"]);

function section(path: string) {
  if (path === "/") return "/";
  if (/^\/projects\/[^/]+\/builder\/?$/.test(path)) return "/projects/builder";
  const first = path.split("/")[1];
  return sections.has(first) ? "/" + first : null;
}

function readPreference() {
  if (location.origin !== "https://builder.example.com" || window !== window.top) return null;
  try {
    const value = localStorage.getItem(preference);
    return value === "allowed" || value === "denied" || value === "regional" ? value : "unset";
  } catch {
    return null;
  }
}

function subscribeToPreference(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(preferenceChanged, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(preferenceChanged, notify);
  };
}

function useAnalyticsPreference() {
  return useSyncExternalStore(subscribeToPreference, readPreference, () => null);
}

function readAdPreference() {
  try {
    const value = localStorage.getItem(adPreference);
    return value === "denied" || (value && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(value)) ? value : null;
  } catch {
    return null;
  }
}

function useAdPreference() {
  return useSyncExternalStore(subscribeToPreference, readAdPreference, () => null);
}

function adClickParameters() {
  const query = new URLSearchParams(location.search);
  return Object.fromEntries(adClickFields.flatMap(key => {
    const value = query.get(key);
    return value && /^[A-Za-z0-9_-]{8,200}$/.test(value) ? [[key, value]] : [];
  }));
}

function withdrawAdMeasurement() {
  // Send the attribution cookie with the withdrawal so pending checkouts can be revoked.
  void fetch("/api/analytics/ads-opt-out", { method: "POST", keepalive: true, referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(4000) })
    .catch(() => {})
    .finally(() => {
      if (readAdPreference() === "denied") {
        document.cookie = "__Host-bump_ads_context=; Path=/; Secure; SameSite=Lax; Max-Age=0";
      }
    });
}

export function AnalyticsPreferences({ variant = "privacy" }: { variant?: "notice" | "footer" | "privacy" }) {
  const choice = useAnalyticsPreference();
  const adChoice = useAdPreference();
  const { mode, adMeasurement } = useContext(CookieModeContext);
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const [allowAnalytics, setAllowAnalytics] = useState(false);
  const [allowAds, setAllowAds] = useState(false);
  const [error, setError] = useState(false);

  if (choice === null || mode === "pending") return null;
  const automatic = mode === "opt-out" && (choice === "unset" || choice === "regional");
  const enabled = mode !== "off" && (choice === "allowed" || automatic);
  const firstVisit = choice === "unset" || (choice === "regional" && mode === "opt-in");
  const adLanding = variant === "notice" && adMeasurement && adChoice === null && Object.keys(adClickParameters()).length > 0;
  if (variant === "notice" && (!(firstVisit || adLanding) || mode === "off" || !path || !section(path))) return null;

  function save(value: "allowed" | "denied" | "regional", ads = false) {
    try {
      localStorage.setItem(preference, value);
      if (adMeasurement || adChoice) {
        localStorage.setItem(adPreference, ads ? (adChoice && adChoice !== "denied" ? adChoice : crypto.randomUUID()) : "denied");
      }
    } catch {
      setError(true);
      return;
    }
    if (!ads && adChoice && adChoice !== "denied") withdrawAdMeasurement();
    if (value === "denied") {
      for (const cookie of document.cookie.split(";")) {
        const key = cookie.trim().split("=")[0];
        if (/^_ga(?:_|$)/.test(key)) {
          document.cookie = key + "=; Max-Age=0; path=/";
          document.cookie = key + "=; Max-Age=0; path=/; domain=builder.example.com";
        }
      }
    }
    setError(false);
    setOpen(false);
    window.dispatchEvent(new Event(preferenceChanged));
  }

  function onOpenChange(next: boolean) {
    if (next) {
      setAllowAnalytics(enabled);
      setAllowAds(adMeasurement && enabled && !!adChoice && adChoice !== "denied");
      setError(false);
    }
    setOpen(next);
  }

  function savePreferences() {
    if (mode === "off" || !allowAnalytics) return save("denied");
    save(automatic ? "regional" : "allowed", allowAds);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {variant === "notice" && (
        <aside aria-label="Cookie notice" className="fixed inset-x-3 bottom-3 z-40 mx-auto max-w-2xl rounded-xl border border-line bg-surface-1 p-3 text-sm text-fg shadow-overlay sm:bottom-5 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-xs">
              We use essential cookies to run Bump AI. Optional cookies {adMeasurement ? "measure site traffic and conversions from Google Ads" : "measure site traffic with Google Analytics"}.{" "}
              <Link href="/privacy#section-8" className="underline underline-offset-2">Privacy</Link>
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="secondary"
                onClick={() => save(!adMeasurement && enabled ? (automatic ? "regional" : "allowed") : "denied")}>
                {!adMeasurement && enabled ? "OK" : "Essential only"}
              </Button>
              {adMeasurement && (
                <Button type="button" size="sm" variant="secondary" onClick={() => save("allowed", true)}>
                  Allow both
                </Button>
              )}
              <DialogTrigger asChild>
                <Button type="button" size="sm" variant="secondary">Manage preferences</Button>
              </DialogTrigger>
            </div>
          </div>
          {error && !open && <p role="alert" className="mt-2">Your browser prevented saving this preference.</p>}
        </aside>
      )}
      {variant === "privacy" && (
        <div id="analytics-preferences" className="mt-4 flex flex-wrap items-center gap-3 text-sm text-fg">
          <span aria-live="polite">Optional analytics is {enabled ? "on" : "off"}.</span>
          <DialogTrigger asChild>
            <Button type="button" size="sm" variant="secondary">Cookie settings</Button>
          </DialogTrigger>
        </div>
      )}
      {variant === "footer" && (
        <DialogTrigger asChild>
          <button type="button" className="cursor-pointer transition-colors hover:text-fg">Cookie settings</button>
        </DialogTrigger>
      )}
      <DialogContent className="w-[calc(100%-2rem)]">
        <DialogHeader>
          <DialogTitle>Cookie preferences</DialogTitle>
          <DialogDescription>Choose which cookies Bump AI can use in this browser.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold">Essential cookies</h3>
              <p className="mt-1 text-sm text-fg-muted">Keep you signed in and support security.</p>
            </div>
            <span className="shrink-0 text-xs text-fg-muted">Always enabled</span>
          </div>
          <div className="flex items-start justify-between gap-4 border-t border-line pt-4">
            <div>
              <h3 className="text-sm font-semibold">Analytics</h3>
              <p id="analytics-cookie-description" className="mt-1 text-sm text-fg-muted">
                {mode === "off" ? "Your browser’s Global Privacy Control signal turns analytics off." : "We use Google Analytics to see which parts of Bump AI people visit."}
              </p>
            </div>
            <Switch aria-label="Analytics cookies" aria-describedby="analytics-cookie-description"
              disabled={mode === "off"} checked={mode !== "off" && allowAnalytics} onCheckedChange={value => {
                setAllowAnalytics(value);
                if (!value) setAllowAds(false);
              }} />
          </div>
          {adMeasurement && <div className="flex items-start justify-between gap-4 border-t border-line pt-4">
            <div>
              <h3 className="text-sm font-semibold">Ad measurement</h3>
              <p id="ads-cookie-description" className="mt-1 text-sm text-fg-muted">
                We measure which Google Ads lead to signups and first paid subscriptions. This also enables Analytics.
              </p>
            </div>
            <Switch aria-label="Ad measurement cookies" aria-describedby="ads-cookie-description"
              disabled={mode === "off"} checked={mode !== "off" && allowAds} onCheckedChange={value => {
                setAllowAds(value);
                if (value) setAllowAnalytics(true);
              }} />
          </div>}
        </div>
        {error && <p role="alert" className="text-sm">Your browser prevented saving this preference.</p>}
        <DialogFooter className="flex-wrap">
          <Button type="button" variant="secondary" onClick={() => save("denied")}>Essential only</Button>
          <Button type="button" variant="secondary" onClick={savePreferences}>Save preferences</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AnalyticsFrame({ automatic, adConsent }: { automatic: boolean; adConsent?: string }) {
  const path = usePathname() || "/";
  const [ready, setReady] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const lastPath = useRef<string | null>(null);

  useEffect(() => {
    if (!ready || path === lastPath.current) return;
    lastPath.current = path;
    const page = section(path);
    if (page) frame.current?.contentWindow?.postMessage({
      page, automatic, adConsent, clicks: adConsent ? adClickParameters() : undefined,
    }, location.origin);
  }, [ready, path, automatic, adConsent]);

  return <iframe hidden title="Site analytics" ref={frame}
    referrerPolicy="no-referrer" src="/site-analytics.html" onLoad={() => setReady(true)} />;
}

export function ProductionAnalytics({ children }: { children: ReactNode }) {
  const choice = useAnalyticsPreference();
  const adChoice = useAdPreference();
  const [settings, setSettings] = useState<CookieSettings>({ mode: "pending", adMeasurement: false });
  useEffect(() => {
    if (location.origin !== "https://builder.example.com" || window !== window.top) return;
    if ("globalPrivacyControl" in navigator && navigator.globalPrivacyControl === true) {
      setSettings({ mode: "off", adMeasurement: false });
      return;
    }
    const controller = new AbortController();
    let current = true;
    const timeout = setTimeout(() => controller.abort(), 4000);
    const fallback: CookieSettings = { mode: "opt-in", adMeasurement: false };
    fetch("/api/analytics/cookie-mode", { credentials: "omit", referrerPolicy: "no-referrer",
      cache: "no-store", signal: controller.signal })
      .then(async (response): Promise<CookieSettings> => {
        if (!response.ok) return fallback;
        const { mode, adMeasurement } = await response.json();
        return { mode: mode === "off" || mode === "opt-out" ? mode : "opt-in", adMeasurement: adMeasurement === true };
      })
      .catch(() => fallback)
      .then(result => { if (current) setSettings(result); })
      .finally(() => clearTimeout(timeout));
    return () => {
      current = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, []);

  const { mode, adMeasurement } = settings;
  const automatic = mode === "opt-out" && (choice === "unset" || choice === "regional");
  const enabled = mode !== "off" && mode !== "pending" && (choice === "allowed" || automatic);
  const adConsent = adMeasurement && enabled && adChoice && adChoice !== "denied" ? adChoice : undefined;
  return <CookieModeContext.Provider value={settings}>
    {children}
    {enabled && <AnalyticsFrame key={adConsent ?? "analytics"} automatic={automatic} adConsent={adConsent} />}
    <AnalyticsPreferences variant="notice" />
  </CookieModeContext.Provider>;
}
