"use client";

import * as React from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Shared copy-to-clipboard control. Toggles a check for 1.5s after copying.
 * Consolidates the copy affordance used across publish, share, invites, and
 * project settings so the interaction is identical everywhere.
 */
export function CopyButton({
  value,
  label = "Copy",
  size = "icon-sm",
  variant = "ghost",
  className,
}: {
  value: string;
  label?: string;
  size?: "icon-sm" | "sm";
  variant?: "ghost" | "secondary";
  className?: string;
}) {
  const [copied, setCopied] = React.useState(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = () => {
    void navigator.clipboard?.writeText(value).catch(() => {});
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };

  if (size === "sm") {
    return (
      <Button type="button" variant={variant} size="sm" onClick={copy} className={className}>
        {copied ? <Check /> : <Copy />}
        {copied ? "Copied" : label}
      </Button>
    );
  }

  return (
    <Button type="button" variant={variant} size="icon-sm" aria-label={label} onClick={copy} className={cn(className)}>
      {copied ? <Check /> : <Copy />}
    </Button>
  );
}
