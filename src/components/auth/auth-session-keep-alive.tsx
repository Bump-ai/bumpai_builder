"use client";

import * as React from "react";
import { useUser } from "@auth0/nextjs-auth0/client";
import { apiClient, isApiEnabled } from "@/lib/api/client";

const SESSION_HEARTBEAT_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Keeps Auth0's rolling application session active while a signed-in user is
 * working on a long-running Builder task that may otherwise use only a socket.
 */
export function AuthSessionKeepAlive() {
  const { user, isLoading } = useUser();

  React.useEffect(() => {
    if (isLoading || !user) return;

    let disposed = false;
    let request: AbortController | null = null;

    const touchSession = async () => {
      if (disposed || document.visibilityState !== "visible" || !navigator.onLine) {
        return;
      }

      request?.abort();
      request = new AbortController();

      try {
        await fetch(`/api/auth/heartbeat?t=${Date.now()}`, {
          cache: "no-store",
          credentials: "same-origin",
          headers: { Accept: "application/json" },
          signal: request.signal,
        });
      } catch {
        // A transient heartbeat failure must never interrupt the user's work.
      }
    };

    const recordVisibleUser = () => {
      if (isApiEnabled() && document.visibilityState === "visible" && navigator.onLine) {
        void apiClient.post("/api/profiles/presence", {}).catch(() => {});
      }
    };
    recordVisibleUser();
    const presenceInterval = window.setInterval(recordVisibleUser, 60_000);
    const touchWhenActive = () => {
      recordVisibleUser();
      if (document.visibilityState === "visible") void touchSession();
    };

    const interval = window.setInterval(
      () => void touchSession(),
      SESSION_HEARTBEAT_INTERVAL_MS,
    );
    document.addEventListener("visibilitychange", touchWhenActive);
    window.addEventListener("online", touchWhenActive);

    return () => {
      disposed = true;
      request?.abort();
      window.clearInterval(interval);
      window.clearInterval(presenceInterval);
      document.removeEventListener("visibilitychange", touchWhenActive);
      window.removeEventListener("online", touchWhenActive);
    };
  }, [isLoading, user]);

  return null;
}
