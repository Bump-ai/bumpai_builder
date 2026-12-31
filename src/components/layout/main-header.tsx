"use client";

import Link from "next/link";
import { Menu } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { UserProfile } from "./user-profile";

/**
 * Global application header (docs/components/topbar.md — MainHeader).
 * Left: mobile menu + logo/wordmark. Right: theme toggle + account menu.
 * The six social links are intentionally removed (client_requirements §5.19/§8).
 */
export function MainHeader({ onMenuClick }: { onMenuClick: () => void }) {
  return (
    <header className="z-30 flex h-16 flex-none items-center justify-between border-b border-line bg-surface-1 px-4 sm:px-6">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onMenuClick}
          aria-label="Open navigation menu"
          className="-ml-1 grid size-9 place-items-center rounded-md text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas md:hidden"
        >
          <Menu className="size-[18px]" />
        </button>
        <Link
          href="/dashboard"
          className="rounded-md transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
          aria-label="Bump AI — dashboard"
        >
          <Logo />
        </Link>
      </div>

      <div className="flex items-center gap-1.5">
        <ThemeToggle />
        <div className="mx-1 h-6 w-px bg-line" aria-hidden />
        <UserProfile />
      </div>
    </header>
  );
}
