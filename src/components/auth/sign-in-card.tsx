"use client";

import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

/**
 * Sign-in / create-account entry (docs/pages/web-app/authentication.md — SignInCard).
 * The documented flow delegates to Auth0 Universal Login; with no auth backend
 * wired, both actions enter the app. Connect Auth0 to restore the real redirects.
 */
export function SignInCard() {
  return (
    <Card padding="lg" className="w-full">
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-1.5 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-fg">Welcome to Bump AI</h2>
        </div>

        <Button className="w-full" asChild>
          <a href="/auth/login?returnTo=%2Fdashboard">Sign In</a>
        </Button>

        <div className="flex items-center gap-3">
          <span className="h-px flex-1 bg-line" />
          <span className="text-xs text-fg-subtle">Or</span>
          <span className="h-px flex-1 bg-line" />
        </div>

        <Button variant="outline" className="w-full" asChild>
          <a href="/auth/login?screen_hint=signup&amp;returnTo=%2Fdashboard">Create Account</a>
        </Button>

        <p className="text-center text-sm text-fg-subtle">
          By continuing, you agree to our Terms of Service and Privacy Policy.
        </p>
      </div>
    </Card>
  );
}
