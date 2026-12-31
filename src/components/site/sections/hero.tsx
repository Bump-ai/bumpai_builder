"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import type { HeroContent } from "@/types";
import { Button } from "@/components/ui/button";
import { PromptComposer } from "@/components/common/prompt-composer";

/**
 * Landing hero (docs: HeroSection — including its documented "animated
 * typewriter placeholder cycling through example prompts"). Documented copy + a
 * prompt composer that carries the idea into the build flow. Uses the exact same
 * shared PromptComposer — sizing, typography and animation — as the dashboard.
 */
export function Hero({ hero }: { hero: HeroContent }) {
  const router = useRouter();
  const [prompt, setPrompt] = React.useState("");

  const start = () => {
    const q = prompt.trim() ? `?prompt=${encodeURIComponent(prompt.trim())}` : "";
    router.push(`/dashboard${q}`);
  };

  return (
    <section className="relative overflow-hidden">
      <div className="mx-auto flex w-full max-w-3xl flex-col items-center gap-6 px-4 pb-8 pt-16 text-center sm:px-6 sm:pt-24">
        {/* landing.md models the hero as title_line1 / title_line2 — two real
            lines — so each takes its own block and the accent line stands alone. */}
        <h1 className="text-display-lg text-fg">
          <span className="block">{hero.titleLine1}</span>
          <span className="text-fg block">{hero.titleLine2}</span>
        </h1>
        <p className="text-body-lg max-w-xl text-fg-muted">{hero.subtitle}</p>

        <div className="mt-2 w-full max-w-xl text-left">
          <PromptComposer
            value={prompt}
            onChange={setPrompt}
            onSubmit={start}
            actions={
              <Button onClick={start}>
                Let&apos;s Bump
                <ArrowRight />
              </Button>
            }
          />
          <p className="mt-4 text-center text-xs text-fg-subtle">{hero.tagline}</p>
        </div>
      </div>
    </section>
  );
}
