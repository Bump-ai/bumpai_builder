"use client";

import * as React from "react";
import { useUser } from "@auth0/nextjs-auth0/client";
import type { Workspace } from "@/types";
import { listWorkspaces } from "@/lib/api/workspaces";
import { ACTIVE_WORKSPACE_KEY } from "@/lib/config/navigation";
import { useProfile } from "@/contexts/profile-context";
import { isReauthenticationRequiredError } from "@/lib/api/authenticated-fetch";

const WORKSPACE_LOAD_ATTEMPTS = 3;

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => window.setTimeout(resolve, milliseconds));

interface WorkspaceContextValue {
  workspaces: Workspace[];
  activeWorkspace: Workspace | null;
  activeWorkspaceId: string | null;
  setActiveWorkspaceId: (id: string) => void;
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

const WorkspaceContext = React.createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const { user, isLoading: isAuthLoading } = useUser();
  const { isLoading: isProfileLoading } = useProfile();
  const [workspaces, setWorkspaces] = React.useState<Workspace[]>([]);
  const [activeWorkspaceId, setActiveId] = React.useState<string | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const requestSequence = React.useRef(0);

  const refresh = React.useCallback(async () => {
    const requestId = ++requestSequence.current;
    if (!user) {
      setWorkspaces([]);
      setActiveId(null);
      setError(null);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      let list: Workspace[] | null = null;
      let lastError: unknown;
      for (let attempt = 0; attempt < WORKSPACE_LOAD_ATTEMPTS; attempt += 1) {
        try {
          list = await listWorkspaces();
          break;
        } catch (error) {
          lastError = error;
          if (attempt < WORKSPACE_LOAD_ATTEMPTS - 1) {
            await wait(200 * (attempt + 1));
          }
        }
      }
      if (!list) throw lastError;
      if (requestId !== requestSequence.current) return;
      setWorkspaces(list);
      setActiveId((current) => {
        const stored = typeof window !== "undefined" ? window.localStorage.getItem(ACTIVE_WORKSPACE_KEY) : null;
        const preferred = current ?? stored;
        if (preferred && list.some((w) => w.id === preferred)) return preferred;
        return list[0]?.id ?? null;
      });
    } catch (error) {
      if (requestId === requestSequence.current) {
        setWorkspaces([]);
        setActiveId(null);
        setError(
          isReauthenticationRequiredError(error)
            ? "Reconnecting your session…"
            : "We couldn't load your workspaces. Please try again.",
        );
      }
      throw error;
    } finally {
      if (requestId === requestSequence.current) setIsLoading(false);
    }
  }, [user]);

  React.useEffect(() => {
    if (isAuthLoading || (user && isProfileLoading)) {
      setIsLoading(true);
      return;
    }
    void refresh().catch((error) => {
      console.error("[WorkspaceProvider] Failed to load workspaces:", error);
    });
  }, [isAuthLoading, isProfileLoading, refresh, user]);

  React.useEffect(() => {
    const handleRefresh = () => {
      void refresh().catch((error) => {
        console.error("[WorkspaceProvider] Failed to refresh workspaces:", error);
      });
    };
    window.addEventListener("refreshWorkspaces", handleRefresh);
    return () => window.removeEventListener("refreshWorkspaces", handleRefresh);
  }, [refresh]);

  const setActiveWorkspaceId = React.useCallback((id: string) => {
    setActiveId(id);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(ACTIVE_WORKSPACE_KEY, id);
      window.dispatchEvent(new CustomEvent("workspaceChanged", { detail: { id } }));
    }
  }, []);

  const activeWorkspace = React.useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId],
  );

  const value = React.useMemo(
    () => ({ workspaces, activeWorkspace, activeWorkspaceId, setActiveWorkspaceId, isLoading, error, refresh }),
    [workspaces, activeWorkspace, activeWorkspaceId, setActiveWorkspaceId, isLoading, error, refresh],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = React.useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used within a WorkspaceProvider");
  return ctx;
}
