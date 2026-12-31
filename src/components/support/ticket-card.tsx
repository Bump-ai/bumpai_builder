import { CheckCircle2, CircleDot, Clock, Loader2 } from "lucide-react";
import type { SupportTicket, TicketPriority, TicketStatus } from "@/types";
import { Tag, type TagProps } from "@/components/ui/tag";
import { relativeTime } from "@/lib/format";

const STATUS: Record<
  TicketStatus,
  { label: string; icon: typeof CircleDot; variant: TagProps["variant"] }
> = {
  open: { label: "Open", icon: CircleDot, variant: "strong" },
  "in-progress": { label: "In progress", icon: Loader2, variant: "brand" },
  resolved: { label: "Resolved", icon: CheckCircle2, variant: "default" },
};

const PRIORITY: Record<
  TicketPriority,
  { label: string; variant: TagProps["variant"] }
> = {
  low: { label: "Low", variant: "default" },
  medium: { label: "Medium", variant: "default" },
  high: { label: "High", variant: "outline" },
  urgent: { label: "Urgent", variant: "danger" },
};

/** Support ticket card (docs: support.md / my-tickets.md ticket list). */
export function TicketCard({ ticket }: { ticket: SupportTicket }) {
  const status = STATUS[ticket.status];
  const priority = PRIORITY[ticket.priority];
  const StatusIcon = status.icon;

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface-1 p-5 shadow-card transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:border-line-strong hover:bg-surface-2 hover:shadow-card-hover sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1">
        <h3 className="truncate text-sm font-semibold text-fg">{ticket.title}</h3>
        {ticket.description && (
          <p className="line-clamp-2 text-sm text-fg-muted">{ticket.description}</p>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-subtle">
          <span>Created {relativeTime(ticket.createdAt)}</span>
          <span className="flex items-center gap-1">
            <Clock className="size-3.5" />
            Updated {relativeTime(ticket.updatedAt)}
          </span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Tag variant={priority.variant}>{priority.label}</Tag>
        <Tag variant={status.variant}>
          <StatusIcon className="size-3" />
          {status.label}
        </Tag>
      </div>
    </div>
  );
}
