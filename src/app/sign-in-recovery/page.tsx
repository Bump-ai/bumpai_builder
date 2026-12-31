import type { Metadata } from "next";
import { Logo } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export const metadata: Metadata = {
  title: "Sign-in recovery",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function SignInRecoveryPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-canvas px-6 py-12">
      <Card padding="lg" className="w-full max-w-md">
        <div className="flex flex-col items-center gap-5 text-center">
          <Logo size="lg" />
          <div className="space-y-3">
            <h1 className="text-2xl font-semibold tracking-tight text-fg">Your sign-in was interrupted</h1>
            <p className="text-sm leading-6 text-fg-muted">
              Return to Bump AI to continue if you’re already signed in, or start a fresh sign-in.
            </p>
          </div>
          {/* The welcome route takes signed-in users to the dashboard and otherwise offers sign-in. */}
          <Button asChild className="w-full sm:w-auto">
            <a href="/welcome">Return to Bump AI</a>
          </Button>
        </div>
      </Card>
    </main>
  );
}
