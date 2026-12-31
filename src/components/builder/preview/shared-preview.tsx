"use client";

import * as React from "react";
import { LogoMark } from "@/components/brand/logo";
import { sharedPreviewApi, type SharedPreviewSession } from "@/lib/api/preview-interactions";
import { emptyPreviewContext } from "@/lib/builder/preview-interactions";
import { Emulator } from "./emulator";

export function SharedPreview() {
  const [session, setSession] = React.useState<SharedPreviewSession>();
  const [api, setApi] = React.useState<ReturnType<typeof sharedPreviewApi>>();
  const [route, setRoute] = React.useState("/");
  const [error, setError] = React.useState("");
  const [context, setContext] = React.useState(emptyPreviewContext);
  React.useEffect(() => {
    const token = window.location.hash.slice(1);
    if (!token) { setError("This preview link is missing or incomplete."); return; }
    let guest = crypto.randomUUID();
    try {
      const key = "bump:preview-guest";
      guest = localStorage.getItem(key) || guest;
      localStorage.setItem(key, guest);
    } catch { /* This visit can still leave feedback. */ }
    const client = sharedPreviewApi(token, guest);
    let active = true;
    const load = () => void client.session().then(data => {
      if (!active) return;
      setSession(data);
      setApi(client);
      setError("");
    }).catch(reason => {
      if (!active) return;
      setSession(undefined);
      setError(reason instanceof Error ? reason.message : "This preview is unavailable.");
    });
    load();
    const timer = window.setInterval(load, 30_000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  return <div className="flex h-dvh flex-col bg-canvas">
    <header className="flex shrink-0 items-center gap-3 border-b border-line bg-surface-1 px-4 py-3">
      <LogoMark size="sm" />
      <h1 className="min-w-0 truncate text-sm font-semibold text-fg">{session?.title || "Shared preview"}</h1>
      <span className="ml-auto shrink-0 text-xs text-fg-muted">Shared preview</span>
    </header>
    <main className="min-h-0 flex-1">
      {session ? <Emulator previewUrl={session.previewUrl} previewMode="static" route={route} onRouteChange={setRoute}
        device="desktop" state="ready" tools={session.allowComments && api ? {
          projectId: session.projectId, mock: false, viewerId: session.viewerId,
          canEdit: false, canComment: true, canModerate: false, canSave: false, guest: true, commentsApi: api,
          active: true, collaborators: [], context, onContext: setContext, onAskBump: () => {}, onWake: () => false,
        } : undefined} /> : <p role={error ? "alert" : "status"} className="p-8 text-center text-sm text-fg-muted">{error || "Opening shared preview…"}</p>}
    </main>
  </div>;
}
