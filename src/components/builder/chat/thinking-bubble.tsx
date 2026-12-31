import { ChevronRight } from "lucide-react";

export function ThinkingBubble({ text = "Thinking…", onDetails, expanded }: {
  text?: string;
  onDetails?: () => void;
  expanded?: boolean;
}) {
  const label = <span className="min-w-0 truncate builder-progress-text" role="status">{text}</span>;
  return (
    <div className="flex min-w-0 items-center text-sm font-medium text-fg-muted">
      {onDetails ? <button type="button" aria-expanded={expanded} onClick={onDetails}
        className="flex max-w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-brand">
        {label}<ChevronRight className={`size-4 shrink-0 transition-transform ${expanded ? "rotate-90" : ""}`} aria-hidden="true" />
      </button> : <div className="px-2 py-2">{label}</div>}
    </div>
  );
}
