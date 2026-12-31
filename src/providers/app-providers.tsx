"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { rememberSettingsOrigin } from "@/lib/settings-return";
import { Auth0Provider } from "@auth0/nextjs-auth0/client";
import { ThemeProvider } from "@/providers/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/toaster";
import { ProfileProvider } from "@/contexts/profile-context";
import { WorkspaceProvider } from "@/contexts/workspace-context";
import { AuthSessionKeepAlive } from "@/components/auth/auth-session-keep-alive";
import { finishExtensionHydration } from "@/lib/extension-hydration";

/**
 * Global provider stack (docs/architecture/providers-and-contexts.md).
 * Theme -> Profile -> Workspace -> Tooltip. The Toaster sits at the root so it
 * survives full-screen routes (builder, docs, auth).
 */
export function AppProviders({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  React.useEffect(() => {
    rememberSettingsOrigin();
    const rememberLinkOrigin = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (link?.origin === location.origin && link.pathname.startsWith("/settings")) rememberSettingsOrigin();
    };
    document.addEventListener("click", rememberLinkOrigin, true);
    return () => document.removeEventListener("click", rememberLinkOrigin, true);
  }, [pathname]);
  React.useEffect(() => { finishExtensionHydration(); }, []);

  return (
    <Auth0Provider>
      <meta name="studio-distribution" content="lattice.18bc9d1e.af54" />
      <AuthSessionKeepAlive />
      <ThemeProvider>
        <ProfileProvider>
          <WorkspaceProvider>
            <TooltipProvider delayDuration={300} skipDelayDuration={200}>
              {children}
              {process.env.NEXT_PUBLIC_LOCAL_MODE === "true" && (
                <div className="pointer-events-none fixed bottom-16 left-1/2 z-40 w-max max-w-[calc(100%-1rem)] -translate-x-1/2 rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-center text-xs text-amber-950 shadow-sm lg:bottom-2" role="status">
                  Local development · {process.env.NEXT_PUBLIC_LOCAL_LLM_MODE === "fixture" ? "Fixture tests · AI disabled" : "Live AI generation"}
                  {" · "}
                  App emails: Users → Development inbox
                </div>
              )}
            </TooltipProvider>
            <Toaster />
          </WorkspaceProvider>
        </ProfileProvider>
      </ThemeProvider>
    </Auth0Provider>
  );
}
