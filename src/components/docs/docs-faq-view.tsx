"use client";

import * as React from "react";
import { HelpCircle } from "lucide-react";
import type { DocFaq } from "@/types";
import { listDocFaqs } from "@/lib/api/docs";
import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from "@/components/ui/accordion";
import { SearchInput } from "@/components/ui/search-input";
import { EmptyState } from "@/components/ui/empty-state";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { FilterChips } from "@/components/common/filter-chips";
import { DocsHeader } from "./docs-header";
import { FaqSubmissionForm } from "./faq-submission-form";

const CATEGORIES = ["All Categories", "General", "Technical", "Billing", "Support"] as const;

/** FAQ (docs/pages/web-app/docs-faq.md). */
export function DocsFaqView() {
  const [faqs, setFaqs] = React.useState<DocFaq[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const [category, setCategory] = React.useState<(typeof CATEGORIES)[number]>("All Categories");

  const load = React.useCallback(() => {
    setLoading(true);
    setError(false);
    return listDocFaqs()
      .then(setFaqs)
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  const filtered = faqs.filter((f) => {
    const inCat = category === "All Categories" || f.category === category;
    const q = search.trim().toLowerCase();
    const inSearch = !q || f.question.toLowerCase().includes(q) || f.answer.toLowerCase().includes(q);
    return inCat && inSearch;
  });

  const clear = () => {
    setSearch("");
    setCategory("All Categories");
  };

  return (
    <div className="flex flex-col gap-8">
      <DocsHeader pill="Help Center" title="Frequently Asked Questions" subtitle="Answers to common questions about Bump AI." />

      <div className="flex flex-col gap-4">
        <SearchInput value={search} onValueChange={setSearch} placeholder="Search questions…" className="max-w-md" aria-label="Search questions" />
        <FilterChips options={CATEGORIES} value={category} onChange={setCategory} ariaLabel="Filter questions by category" />
      </div>

      {loading ? (
        <div className="grid place-items-center py-16">
          <Spinner />
        </div>
      ) : error ? (
        <EmptyState
          icon={<HelpCircle />}
          title="Couldn’t load questions"
          description="Something went wrong while loading the FAQ."
          action={
            <Button variant="secondary" onClick={() => void load()}>
              Try again
            </Button>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<HelpCircle />}
          title="No questions found"
          description={
            search.trim() || category !== "All Categories"
              ? "No questions match your filters."
              : "Frequently asked questions will appear here once the Bump AI backend is connected."
          }
          action={
            (search.trim() || category !== "All Categories") && (
              <Button variant="secondary" onClick={clear}>
                Clear Filters
              </Button>
            )
          }
        />
      ) : (
        <div className="flex flex-col gap-3">
          <Accordion type="single" collapsible className="w-full">
            {filtered.map((f) => (
              <AccordionItem key={f.id} value={f.id}>
                <AccordionTrigger>
                  <span className="flex items-center gap-3">
                    {f.question}
                    <Tag>{f.category}</Tag>
                  </span>
                </AccordionTrigger>
                <AccordionContent>{f.answer}</AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
          <p className="text-xs text-fg-subtle">
            Showing <span className="tabular-nums">{filtered.length}</span> of{" "}
            <span className="tabular-nums">{faqs.length}</span> questions
          </p>
        </div>
      )}

      <FaqSubmissionForm />
    </div>
  );
}
