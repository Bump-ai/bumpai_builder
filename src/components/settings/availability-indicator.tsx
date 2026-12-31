import { Check, Loader2, X } from "lucide-react";
import type { AvailabilityStatus } from "@/hooks/use-availability";

/** Inline availability indicator for username/handle fields. */
export function AvailabilityIndicator({ status }: { status: AvailabilityStatus }) {
  if (status === "checking") return <Loader2 className="size-4 animate-spin text-fg-subtle" aria-label="Checking availability" />;
  if (status === "available") return <Check className="size-4 text-success" aria-label="Available" />;
  if (status === "taken" || status === "invalid") return <X className="size-4 text-danger-text" aria-label="Unavailable" />;
  return null;
}
