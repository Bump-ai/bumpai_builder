"use client";

import * as React from "react";
import Link from "next/link";
import type { SocialLink } from "@/types";
import { Logo } from "@/components/brand/logo";
import { listSocialLinks } from "@/lib/api/content";
import { AnalyticsPreferences } from "./production-analytics";

const GROUPS: { label: string; links: { label: string; href: string }[] }[] = [
  {
    label: "Product",
    links: [
      { label: "Pricing", href: "/pricing" },
      { label: "Docs", href: "/docs" },
      { label: "Blog", href: "/blog" },
    ],
  },
  {
    label: "Company",
    links: [
      { label: "About", href: "/about" },
      { label: "Contact", href: "/contact" },
    ],
  },
  {
    label: "Legal",
    links: [
      { label: "Privacy", href: "/privacy" },
      { label: "Terms", href: "/terms" },
    ],
  },
];

/**
 * Public site footer (docs/pages/website/layout.md, Footer). Documented link
 * groups + dynamic social links from the data layer. The non-functional
 * newsletter input is intentionally omitted (client_requirements §4.4).
 */
export function SiteFooter() {
  const [socials, setSocials] = React.useState<SocialLink[]>([]);

  React.useEffect(() => {
    void listSocialLinks().then(setSocials);
  }, []);

  return (
    <footer className="border-t border-line bg-surface-1">
      {/* The brand column was 1.5fr ≈ 370px — far too narrow for a 107-character
          lede, which is what forced the cramped wrap. At ~55 characters the long
          word "production-ready" cannot fit on the first line, so it broke early
          and stranded "power of AI." as a 12-character orphan — the breaks that
          "don't look intentional". 2.5fr gives the column ~505px (~63 characters),
          which lands the wrap on the sentence boundary in two balanced lines. The
          three link columns still have ~200px each, ample for their labels. */}
      <div className="mx-auto grid w-full max-w-7xl gap-10 px-4 py-12 sm:px-6 md:grid-cols-[2.5fr_repeat(3,1fr)]">
        {/* Vertical rhythm: logo → lede → socials on a single 20px step, so the
            brand column reads as one considered block rather than three stacked
            fragments. It matches the 4-unit rhythm the link columns use. */}
        <div className="flex flex-col items-start gap-5">
          {/* Same hover language as the header brand mark — the lockup lifts and
              the mark's brand shadow deepens. Tokens + existing motion only. */}
          <Link
            href="/"
            aria-label="Bump AI — home"
            className="group/logo inline-flex w-fit rounded-md transition-transform duration-150 ease-out hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
          >
            <Logo />
          </Link>
          {/* This is a marketing surface (the footer renders only under the public
              layout), so the lede sits one step up the scale from product `body`:
              text-base · 400. The density was never the leading multiplier — it was
              the SIZE: at text-sm the line box was 22.75px. At text-base with
              leading-7 it is 28px, which is what lets two lines breathe.

              `text-balance` (not `text-pretty`): pretty only protects the LAST line
              from an orphan, whereas balance evens out every line — which is what a
              two-line lede actually needs. max-w-lg keeps the measure inside the
              56–68-character window where the copy breaks on its sentence boundary. */}
          <p className="max-w-lg text-balance text-base leading-7 text-fg-muted">
            The fastest way to turn your ideas into production ready applications. Build anything with the power of AI.
          </p>
          {socials.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {socials.map((s) => (
                <a
                  key={s.id}
                  href={s.url}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-md border border-line px-2.5 py-1 text-xs font-medium text-fg-muted transition-colors hover:border-line-strong hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
                >
                  {s.platform}
                </a>
              ))}
            </div>
          )}
        </div>

        {GROUPS.map((group) => (
          <div key={group.label} className="flex flex-col gap-4">
            {/* Was text-xs/fg-subtle — below the type scale's smallest label role,
                which is why the columns read as an afterthought. This is the
                documented `label-selected` role: text-sm · 600 · fg (§2.2.1). */}
            <p className="text-sm font-semibold text-fg">{group.label}</p>
            <ul className="flex flex-col gap-2.5">
              {group.links.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    className="rounded-sm text-sm text-fg-muted transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <div className="border-t border-line">
        <div className="mx-auto flex w-full max-w-7xl flex-col items-center justify-between gap-2 px-4 py-6 text-xs text-fg-subtle sm:flex-row sm:px-6">
          <p>© {new Date().getFullYear()} Bump AI. All rights reserved.</p>
          <div className="flex items-center gap-4">
            <Link href="/privacy" className="transition-colors hover:text-fg">Privacy</Link>
            <Link href="/terms" className="transition-colors hover:text-fg">Terms</Link>
            <AnalyticsPreferences variant="footer" />
          </div>
        </div>
      </div>
    </footer>
  );
}
