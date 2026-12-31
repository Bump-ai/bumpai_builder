"use client";

import * as React from "react";
import { LifeBuoy, Mail, Plus, Ticket } from "lucide-react";
import type { SupportFaqItem, SupportTicket } from "@/types";
import { getSupportFaqs, getSupportTickets } from "@/lib/api/support";
import { PageContainer, PageHeading } from "@/components/layout/page-container";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tag } from "@/components/ui/tag";
import { SearchInput } from "@/components/ui/search-input";
import { EmptyState } from "@/components/ui/empty-state";
import { Spinner } from "@/components/ui/spinner";
import { FilterChips } from "@/components/common/filter-chips";
import { CONTACT_EMAILS } from "@/lib/content/site-content";
import { SupportTicketModal } from "./support-ticket-modal";
import { TicketCard } from "./ticket-card";

const FAQ_CATEGORIES = [
  "All",
  "Getting Started",
  "Technical",
  "Billing",
  "Integrations",
  "Deployment",
] as const;

/** Support center (docs/pages/web-app/support.md). */
export function SupportView() {
  const [faqs, setFaqs] = React.useState<SupportFaqItem[]>([]);
  const [tickets, setTickets] = React.useState<SupportTicket[]>([]);
  const [faqLoading, setFaqLoading] = React.useState(true);
  const [ticketsLoading, setTicketsLoading] = React.useState(true);
  const [faqError, setFaqError] = React.useState(false);
  const [ticketsError, setTicketsError] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const [category, setCategory] =
    React.useState<(typeof FAQ_CATEGORIES)[number]>("All");
  const [modalOpen, setModalOpen] = React.useState(false);

  const loadFaqs = React.useCallback(() => {
    setFaqLoading(true);
    setFaqError(false);
    return getSupportFaqs()
      .then(setFaqs)
      .catch(() => setFaqError(true))
      .finally(() => setFaqLoading(false));
  }, []);

  const loadTickets = React.useCallback(() => {
    setTicketsLoading(true);
    setTicketsError(false);
    return getSupportTickets({ limit: 100 })
      .then((result) => setTickets(result.tickets))
      .catch(() => setTicketsError(true))
      .finally(() => setTicketsLoading(false));
  }, []);

  React.useEffect(() => {
    void loadFaqs();
    void loadTickets();
  }, [loadFaqs, loadTickets]);

  const filteredFaqs = faqs.filter((faq) => {
    const inCategory = category === "All" || faq.category === category;
    const query = search.trim().toLowerCase();
    const inSearch =
      !query ||
      faq.question.toLowerCase().includes(query) ||
      faq.answer.toLowerCase().includes(query);
    return inCategory && inSearch;
  });

  const clearFilters = () => {
    setSearch("");
    setCategory("All");
  };

  const onCreated = (ticket: SupportTicket) => {
    setTickets((current) => [
      ticket,
      ...current.filter((item) => item.id !== ticket.id),
    ]);
  };

  return (
    <PageContainer width="wide">
      <PageHeading
        title="Support Center"
        description="Find answers and manage your support tickets."
      />

      <Tabs defaultValue="faq" className="mt-8">
        <TabsList>
          <TabsTrigger value="faq">FAQ</TabsTrigger>
          <TabsTrigger value="tickets">My Tickets</TabsTrigger>
        </TabsList>

        <TabsContent value="faq" className="mt-6 flex flex-col gap-6">
          <div className="flex flex-col gap-4">
            <SearchInput
              value={search}
              onValueChange={setSearch}
              placeholder="Search FAQs…"
              className="max-w-md"
              aria-label="Search FAQs"
            />
            <FilterChips
              options={FAQ_CATEGORIES}
              value={category}
              onChange={setCategory}
              ariaLabel="Filter FAQs by category"
            />
          </div>

          {faqLoading ? (
            <div className="grid place-items-center py-16">
              <Spinner />
            </div>
          ) : faqError ? (
            <EmptyState
              icon={<LifeBuoy />}
              title="Couldn’t load answers"
              description="Something went wrong while loading the FAQ."
              action={
                <Button variant="secondary" onClick={() => void loadFaqs()}>
                  Try again
                </Button>
              }
            />
          ) : filteredFaqs.length === 0 ? (
            <EmptyState
              icon={<LifeBuoy />}
              title="No FAQ items found"
              description={
                search.trim() || category !== "All"
                  ? "No answers match your filters."
                  : "Help articles will appear here once the Bump AI backend is connected."
              }
              action={
                (search.trim() || category !== "All") && (
                  <Button variant="secondary" onClick={clearFilters}>
                    Clear filters
                  </Button>
                )
              }
            />
          ) : (
            <div className="flex flex-col gap-3">
              {filteredFaqs.map((faq) => (
                <Card key={faq.id} padding="lg" className="flex flex-col gap-2">
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="text-sm font-semibold text-fg">{faq.question}</h3>
                    <Tag>{faq.category}</Tag>
                  </div>
                  <p className="text-sm leading-relaxed text-fg-muted">
                    {faq.answer}
                  </p>
                </Card>
              ))}
            </div>
          )}

          <Card padding="lg" className="flex flex-col items-center gap-4 text-center">
            <div className="flex flex-col gap-1">
              <h3 className="text-base font-semibold text-fg">Still need help?</h3>
              <p className="text-sm text-fg-muted">
                Reach out and our team will get back to you.
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button onClick={() => setModalOpen(true)}>
                <Ticket />
                Create Support Ticket
              </Button>
              <Button variant="secondary" asChild>
                <a href={`mailto:${CONTACT_EMAILS.support}`}>
                  <Mail />
                  Email Support
                </a>
              </Button>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="tickets" className="mt-6 flex flex-col gap-6">
          <Card
            padding="lg"
            className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex flex-col gap-0.5">
              <h3 className="text-base font-semibold text-fg">
                Create New Support Ticket
              </h3>
              <p className="text-sm text-fg-muted">
                Describe an issue and we&apos;ll help you resolve it.
              </p>
            </div>
            <Button onClick={() => setModalOpen(true)}>
              <Plus />
              Create Ticket
            </Button>
          </Card>

          <div className="flex flex-col gap-3">
            <h3 className="text-sm font-semibold text-fg">Your Support Tickets</h3>
            {ticketsLoading ? (
              <div className="grid place-items-center py-16">
                <Spinner />
              </div>
            ) : ticketsError ? (
              <EmptyState
                icon={<Ticket />}
                title="Couldn’t load tickets"
                description="Something went wrong while loading your tickets."
                action={
                  <Button variant="secondary" onClick={() => void loadTickets()}>
                    Try again
                  </Button>
                }
              />
            ) : tickets.length === 0 ? (
              <EmptyState
                icon={<Ticket />}
                title="No support tickets yet"
                description="Tickets you create will appear here."
                action={
                  <Button variant="secondary" onClick={() => setModalOpen(true)}>
                    Create Your First Ticket
                  </Button>
                }
              />
            ) : (
              tickets.map((ticket) => <TicketCard key={ticket.id} ticket={ticket} />)
            )}
          </div>
        </TabsContent>
      </Tabs>

      <SupportTicketModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        onCreated={onCreated}
      />
    </PageContainer>
  );
}
