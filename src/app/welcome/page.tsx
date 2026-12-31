import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/brand/logo";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { SignInCard } from "@/components/auth/sign-in-card";
import { auth0 } from "@/lib/auth0";
import { redirect } from "next/navigation";

export const metadata: Metadata = { title: "Welcome" };

/**
 * Sign-in landing (docs/pages/web-app/welcome.md). Full-screen — bypasses both
 * the site chrome and the app shell.
 */
export default async function WelcomePage() {
  const mockBackend =
    process.env.NEXT_PUBLIC_BUILDER_BACKEND === "browser-mock" ||
    process.env.NEXT_PUBLIC_BUILDER_BACKEND === "server-mock";

  if (!mockBackend) {
    const session = await auth0.getSession();
    if (session) redirect("/dashboard");
  }

  return (
    <div className="flex min-h-screen flex-col bg-canvas">
      <header className="flex items-center justify-between px-6 py-5 sm:px-10">
        <Link
          href="/"
          aria-label="Bump AI — home"
          className="group/logo inline-flex rounded-md transition-transform duration-150 ease-out hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
        >
          <Logo size="lg" />
        </Link>
        <ThemeToggle />
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-1 items-center px-6 pb-24 pt-8 sm:px-10 sm:pb-32 sm:pt-12">
        <div className="grid w-full items-center gap-12 lg:grid-cols-2">
          <div className="flex flex-col gap-5 text-center lg:text-left">
            {/* "Build apps with" is held together on one line and "AI magic" is
                given its own — the accent is the focal point, so it never shares a
                line and "with" can never orphan onto it. `block` (not text-balance,
                which would re-flow the break). */}
            <h1 className="text-display-lg text-fg">
              <span className="block">Build apps with</span>
              <span className="block">
                <span className="text-fg">AI magic</span>
              </span>
            </h1>
            <p className="text-body-lg mx-auto max-w-md text-fg-muted lg:mx-0">
              Build mobile &amp; web apps with AI. No coding required.
            </p>
          </div>
          <div className="mx-auto w-full max-w-sm">
            <SignInCard />
          </div>
        </div>
      </main>
    </div>
  );
}
