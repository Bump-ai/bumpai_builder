"use client";

import * as React from "react";
import { useUser } from "@auth0/nextjs-auth0/client";
import { useWorkspace } from "@/contexts/workspace-context";

const changedEvent = "bump:project-preferences";
const empty = { pinned: [] as string[], hidden: [] as string[] };
const strings = (value: unknown) => Array.isArray(value)
  ? value.filter((id): id is string => typeof id === "string")
  : [];

export function useProjectPreferences() {
  const { user } = useUser();
  const { activeWorkspaceId } = useWorkspace();
  const key = `bump:rail:${user?.sub ?? "local"}:${activeWorkspaceId ?? "default"}`;
  const read = React.useCallback(() => {
    try { return localStorage.getItem(key) ?? ""; } catch { return ""; }
  }, [key]);
  const [temporary, setTemporary] = React.useState<{ key: string; raw: string }>();
  const raw = React.useSyncExternalStore(subscribe, read, () => "");
  const current = temporary?.key === key ? temporary.raw : raw;
  const preferences = React.useMemo(() => {
    if (!current) return empty;
    try {
      const data = JSON.parse(current);
      return { pinned: strings(data?.pinned), hidden: strings(data?.hidden) };
    } catch { return empty; }
  }, [current]);
  const toggle = (id: string, kind: "pinned" | "hidden") => {
    const values = preferences[kind];
    const next = values.includes(id) ? values.filter(value => value !== id) : [id, ...values];
    const encoded = JSON.stringify({ ...preferences, [kind]: next });
    try {
      localStorage.setItem(key, encoded);
      setTemporary(undefined);
      window.dispatchEvent(new Event(changedEvent));
    } catch { setTemporary({ key, raw: encoded }); }
  };
  return { ...preferences, toggle };
}

function subscribe(onChange: () => void) {
  window.addEventListener(changedEvent, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(changedEvent, onChange);
    window.removeEventListener("storage", onChange);
  };
}
