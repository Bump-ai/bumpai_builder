"use client";

import * as React from "react";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { useTypedPlaceholder } from "@/hooks/use-typed-placeholder";
import { cn } from "@/lib/utils";

/**
 * The Bump AI prompt composer — ONE shared component behind both the landing
 * hero (docs/pages/website/landing.md — HeroSection) and the dashboard
 * AppPrompt (docs/pages/web-app/dashboard.md). Identical box, sizing,
 * typography and typewriter placeholder on both surfaces; each caller supplies
 * only its own action row.
 *
 * Sizing: the docs floor the textarea at `min-h-[120px]`; it sits deliberately
 * above that floor here, with roomier padding and the `text-base` step of the
 * type scale (§2.2.1), so the composer carries the weight of the primary action
 * on the page. Enter submits · Shift+Enter newline (dashboard.md).
 */
export function PromptComposer({
  value,
  onChange,
  onSubmit,
  disabled,
  invalid,
  actions,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
  invalid?: boolean;
  /** The composer's action row — the primary button, plus any hint text. */
  actions: React.ReactNode;
  className?: string;
}) {
  // Animate only while the composer is empty and idle, so the rotation can never
  // compete with the user's own typing.
  const placeholder = useTypedPlaceholder(!value && !disabled);

  return (
    <Card padding="none" className={cn("overflow-hidden", className)}>
      <Textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            onSubmit();
          }
        }}
        placeholder={placeholder}
        disabled={disabled}
        // The placeholder animates, so it can't serve as the accessible name.
        aria-label="Describe the app you want to build"
        aria-invalid={invalid ? true : undefined}
        className={cn(
          "min-h-[148px] resize-none border-0 bg-transparent p-5 text-base leading-relaxed shadow-none focus-visible:ring-0",
          invalid && "text-danger-text placeholder:text-danger-text",
        )}
      />
      <div className="flex items-center justify-end gap-3 border-t border-line px-5 py-4">{actions}</div>
    </Card>
  );
}
