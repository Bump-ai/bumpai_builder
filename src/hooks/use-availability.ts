"use client";

import * as React from "react";
import { isApiEnabled } from "@/lib/api/client";

export type AvailabilityStatus = "idle" | "invalid" | "checking" | "available" | "taken" | "ok";

/**
 * Debounced availability check for username/handle fields
 * (docs: account-settings.md, workspace.md — 600ms debounce). When no backend
 * is connected it validates format only ("ok") rather than fabricating a result.
 */
export function useAvailability({
  value,
  original,
  validate,
  check,
}: {
  value: string;
  original: string;
  validate: (v: string) => string | null;
  check: (v: string) => Promise<boolean>;
}) {
  const [status, setStatus] = React.useState<AvailabilityStatus>("idle");
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const trimmed = value.trim();
    if (!trimmed || trimmed === original) {
      setStatus("idle");
      setError(null);
      return;
    }
    const formatError = validate(trimmed);
    if (formatError) {
      setStatus("invalid");
      setError(formatError);
      return;
    }
    if (!isApiEnabled()) {
      setStatus("ok");
      setError(null);
      return;
    }
    setStatus("checking");
    setError(null);
    const t = setTimeout(async () => {
      const available = await check(trimmed);
      setStatus(available ? "available" : "taken");
      setError(available ? null : "This is already taken.");
    }, 600);
    return () => clearTimeout(t);
  }, [value, original, validate, check]);

  const blocksSave = status === "invalid" || status === "taken" || status === "checking";
  return { status, error, blocksSave };
}
