"use client";

import * as React from "react";
import { useTheme } from "next-themes";

/**
 * Dashboard ambient backdrop — an aurora behind the creation area.
 *
 * Three CSS-only layers:
 *
 *   1. INDIGO lobe, left of centre  (`--ambient`)
 *   2. MAGENTA lobe, right of centre (`--ambient-alt`)
 *   3. A neutral VIGNETTE easing the corners down.
 *
 * The two lobes deliberately OVERLAP. Where they cross they merge into a
 * pink-violet that is in neither token, and each fades to `transparent`, so the
 * whole thing vanishes into the canvas instead of ending on an edge. That merge
 * is the entire effect — one lobe alone is just a coloured blob.
 *
 * The hues are the product's own accent (`brand` → `brand-alt`), so this is Bump
 * AI's aurora, not a copy of anyone else's.
 *
 * The vignette is not decoration either: it is what gives the glow somewhere to
 * fade TO. Without it the lobes dissolve into a flat plane and read as haze.
 */
export function AmbientBackdrop() {
  const { resolvedTheme } = useTheme();
  const previousTheme = React.useRef<string | undefined>(undefined);
  const [animationCycle, setAnimationCycle] = React.useState(0);

  React.useEffect(() => {
    if (!resolvedTheme) return;
    if (previousTheme.current && previousTheme.current !== resolvedTheme) {
      setAnimationCycle((cycle) => cycle + 1);
    }
    previousTheme.current = resolvedTheme;
  }, [resolvedTheme]);

  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <div key={animationCycle} className="absolute inset-0">
        <div className="ambient-lobe-enter ambient-lobe-enter-primary absolute inset-x-0 top-0 h-[760px] bg-[radial-gradient(50%_55%_at_34%_12%,hsl(var(--ambient)),transparent_70%)]" />
        <div className="ambient-lobe-enter ambient-lobe-enter-secondary absolute inset-x-0 top-0 h-[760px] bg-[radial-gradient(48%_52%_at_66%_16%,hsl(var(--ambient-alt)),transparent_70%)]" />
        <div className="ambient-sparkle-enter absolute inset-x-0 -top-24 h-[760px]" />
        <div className="ambient-vignette-enter absolute inset-0 bg-[radial-gradient(130%_80%_at_50%_12%,transparent_38%,hsl(var(--ambient-edge)))]" />
      </div>
    </div>
  );
}
