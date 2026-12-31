"use client";

import * as React from "react";
import { Plus, Ticket } from "lucide-react";
import type { SupportTicket, TicketStatus } from "@/types";
import { getSupportTickets } from "@/lib/api/support";
import { PageContainer, PageHeading } from "@/components/layout/page-container";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { EmptyState } from "@/components/ui/empty-state";
import { Spinner } from "@/components/ui/spinner";
import { FilterChips } from "@/components/common/filter-chips";
import { SupportTicketModal } from "./support-ticket-modal";
import { TicketCard } from "./ticket-card";

type StatusFilter = "all" | TicketStatus;
const STATUS_FILTERS: { label: string; value: StatusFilter }[] = [
  { label: "All", value: "all" },
  { label: "Open", value: "open" },
  { label: "In Progress", value: "in-progress" },
  { label: "Resolved", value: "resolved" },
];

/** My Tickets (docs/pages/web-app/my-tickets.md). */
export function MyTicketsView() {
  const [tickets, setTickets] = React.useState<SupportTicket[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [error, setError] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const deferredSearch = React.useDeferredValue(search);
  const [status, setStatus] = React.useState<StatusFilter>("all");
  const [page, setPage] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const [hasMore, setHasMore] = React.useState(false);
  const [modalOpen, setModalOpen] = React.useState(false);
  const requestSequence = React.useRef(0);

  const load = React.useCallback(
    async (nextPage = 1, append = false) => {
      const sequence = ++requestSequence.current;
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(false);
      try {
        const result = await getSupportTickets({
          page: nextPage,
          limit: 20,
          status,
          search: deferredSearch,
        });
        if (sequence !== requestSequence.current) return;
        setTickets((current) => {
          if (!append) return result.tickets;
          const merged = new Map(current.map((ticket) => [ticket.id, ticket]));
          for (const ticket of result.tickets) merged.set(ticket.id, ticket);
          return [...merged.values()];
        });
        setPage(result.page);
        setTotal(result.total);
        setHasMore(result.hasMore);
      } catch {
        if (sequence !== requestSequence.current) return;
        setError(true);
      } finally {
        if (sequence === requestSequence.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [deferredSearch, status],
  );

  React.useEffect(() => {
    void load(1, false);
  }, [load]);

  const onCreated = (ticket: SupportTicket) => {
    setSearch("");
    setStatus("all");
    setTickets((current) => {
      const alreadyPresent = current.some((item) => item.id === ticket.id);
      if (!alreadyPresent) setTotal((value) => value + 1);
      return [ticket, ...current.filter((item) => item.id !== ticket.id)];
    });
  };

  return (
    <PageContainer width="wide">
      <PageHeading
        title="My Tickets"
        description="Track and manage your support requests."
        actions={
          <Button onClick={() => setModalOpen(true)}>
            <Plus />
            New Ticket
          </Button>
        }
      />

      <div className="mt-8 flex flex-col gap-4">
        <SearchInput
          value={search}
          onValueChange={setSearch}
          placeholder="Search tickets…"
          className="max-w-md"
          aria-label="Search tickets"
        />
        <FilterChips<StatusFilter>
          options={STATUS_FILTERS}
          value={status}
          onChange={setStatus}
          ariaLabel="Filter tickets by status"
        />
      </div>

      <div className="mt-6">
        {loading ? (
          <div className="grid place-items-center py-16">
            <Spinner />
          </div>
        ) : error ? (
          <EmptyState
            icon={<Ticket />}
            title="Couldn’t load tickets"
            description="Something went wrong while loading your tickets."
            action={
              <Button variant="secondary" onClick={() => void load(1, false)}>
                Try again
              </Button>
            }
          />
        ) : tickets.length === 0 ? (
          <EmptyState
            icon={<Ticket />}
            title={deferredSearch.trim() || status !== "all" ? "No tickets found" : "No support tickets yet"}
            description={
              deferredSearch.trim() || status !== "all"
                ? "No tickets match your current filters."
                : "Tickets you create will appear here."
            }
            action={
              <Button variant="secondary" onClick={() => setModalOpen(true)}>
                Create New Ticket
              </Button>
            }
          />
        ) : (
          <div className="flex flex-col gap-3">
            {tickets.map((ticket) => (
              <TicketCard key={ticket.id} ticket={ticket} />
            ))}
            <p className="mt-2 text-xs text-fg-subtle">
              Showing <span className="tabular-nums">{tickets.length}</span> of{" "}
              <span className="tabular-nums">{total}</span> tickets
            </p>
            {hasMore && (
              <Button
                className="self-center"
                variant="secondary"
                loading={loadingMore}
                onClick={() => void load(page + 1, true)}
              >
                Load more
              </Button>
            )}
          </div>
        )}
      </div>

      <SupportTicketModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        onCreated={onCreated}
      />
    </PageContainer>
  );
}
