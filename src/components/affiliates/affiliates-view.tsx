"use client";

import * as React from "react";
import type { AffiliateContent } from "@/types";
import { getAffiliateContent } from "@/lib/api/support";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from "@/components/ui/accordion";
import { LogoMark } from "@/components/brand/logo";
import { AffiliateSignupModal } from "./affiliate-signup-modal";

const EMPTY: AffiliateContent = { hero: { title: "", subtitle: "" }, stats: [], steps: [], benefits: [], faqs: [] };

// Documented hero stat tiles (affiliates.md). Labels are documented; values are
// backend-owned and show a neutral placeholder until connected.
const STAT_LABELS = ["Commission Rate", "Cookie Period", "Min. Payout", "Avg. Response"];

/** Affiliate program (docs/pages/web-app/affiliates.md). Program specifics are
 *  backend/content-owned; the frame + documented CTAs render without a backend. */
export function AffiliatesView() {
  const [content, setContent] = React.useState<AffiliateContent>(EMPTY);
  const [signupOpen, setSignupOpen] = React.useState(false);

  React.useEffect(() => {
    void getAffiliateContent().then(setContent);
  }, []);

  const openSignup = () => setSignupOpen(true);

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-16 sm:px-6 sm:py-20">
      {/* Hero */}
      <section className="flex flex-col items-center gap-5 text-center">
        <h1 className="max-w-2xl text-3xl font-semibold tracking-tight text-fg sm:text-4xl">
          {content.hero.title || "Bump AI Affiliate Program"}
        </h1>
        <p className="max-w-xl text-base text-fg-muted">
          {content.hero.subtitle || "Earn commission by referring people to Bump AI."}
        </p>

        <div className="mt-2 grid w-full max-w-2xl grid-cols-2 gap-3 md:grid-cols-4">
          {STAT_LABELS.map((label) => {
            const value = content.stats.find((s) => s.label === label)?.value ?? "—";
            return (
              <div key={label} className="flex flex-col gap-0.5 rounded-lg border border-line bg-surface-1 p-4 shadow-card">
                <span className="text-lg font-semibold tabular-nums text-fg">{value}</span>
                <span className="text-xs text-fg-subtle">{label}</span>
              </div>
            );
          })}
        </div>

        <Button size="lg" className="mt-2" onClick={openSignup}>
          Become an Affiliate
        </Button>
      </section>

      {/* How it works */}
      {content.steps.length > 0 && (
        <section className="mt-20">
          <h2 className="text-center text-2xl font-semibold tracking-tight text-fg">How It Works</h2>
          <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            {content.steps.map((step, i) => (
              <div key={i} className="flex flex-col gap-2">
                <span className="grid size-8 place-items-center rounded-full bg-brand-soft text-sm font-semibold text-brand-text">
                  {i + 1}
                </span>
                <h3 className="text-sm font-semibold text-fg">{step.title}</h3>
                <p className="text-sm leading-relaxed text-fg-muted">{step.description}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Benefits */}
      {content.benefits.length > 0 && (
        <section className="mt-20 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {content.benefits.map((b, i) => (
            <Card key={i} padding="lg" className="flex flex-col gap-1.5">
              <h3 className="text-sm font-semibold text-fg">{b.title}</h3>
              {b.subtitle && <p className="text-xs text-fg-subtle">{b.subtitle}</p>}
              <p className="mt-1 text-sm leading-relaxed text-fg-muted">{b.description}</p>
            </Card>
          ))}
        </section>
      )}

      {/* CTA band */}
      <section className="mt-20 flex flex-col items-center gap-4 rounded-xl border border-line bg-surface-2 px-6 py-12 text-center">
        <Button size="lg" onClick={openSignup}>
          Join for Free
        </Button>
      </section>

      {/* FAQ */}
      {content.faqs.length > 0 && (
        <section className="mt-20">
          <h2 className="text-center text-2xl font-semibold tracking-tight text-fg">Frequently asked questions</h2>
          <Accordion type="single" collapsible className="mx-auto mt-6 max-w-2xl">
            {content.faqs.map((f, i) => (
              <AccordionItem key={i} value={`faq-${i}`}>
                <AccordionTrigger>{f.question}</AccordionTrigger>
                <AccordionContent>{f.answer}</AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </section>
      )}

      {/* Final CTA */}
      <section className="mt-20 flex flex-col items-center gap-4 text-center">
        <LogoMark size="lg" />
        <Button size="lg" onClick={openSignup}>
          Get Started Now
        </Button>
      </section>

      <AffiliateSignupModal open={signupOpen} onOpenChange={setSignupOpen} />
    </div>
  );
}
