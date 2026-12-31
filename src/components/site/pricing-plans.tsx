"use client";

import Link from "next/link";
import { Check, Tag as TagIcon } from "lucide-react";
import type { PricingPlan } from "@/types";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { EmptyState } from "@/components/ui/empty-state";
import { compact } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Pricing plan grid for monthly plans from the content layer. */
export function PricingPlans({ plans }: { plans: PricingPlan[] }) {
  return (
    <div className="flex flex-col gap-8">
      {plans.length === 0 ? (
        <EmptyState
          icon={<TagIcon />}
          title="No plans available"
          description="Pricing plans will appear here once they're published."
          action={
            <Button asChild variant="secondary">
              <Link href="/contact">Contact us</Link>
            </Button>
          }
        />
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {plans.map((plan) => {
            const price = plan.monthlyPrice;
            const messages = plan.monthlyCredits;
            const integrations = plan.monthlyIntegrationCredits;
            return (
              <div
                key={plan.id}
                className={cn(
                  "relative flex flex-col gap-5 rounded-lg border bg-surface-1 p-6 shadow-card transition-[border-color,box-shadow] duration-150 ease-out hover:shadow-card-hover",
                  plan.popular ? "border-brand" : "border-line hover:border-line-strong",
                )}
              >
                {plan.popular && (
                  <span className="absolute -top-2.5 left-6">
                    <Tag variant="brand">Popular</Tag>
                  </span>
                )}
                <div className="flex flex-col gap-1">
                  <p className="text-base font-semibold text-fg">{plan.name}</p>
                  {plan.description && <p className="text-sm text-fg-muted">{plan.description}</p>}
                </div>
                <div className="flex items-baseline gap-1">
                  <span className="tabular text-3xl font-semibold tracking-tight text-fg">${price}</span>
                  <span className="text-sm text-fg-subtle">/mo</span>
                </div>
                <p className="text-xs text-fg-subtle">Billed monthly</p>
                <div className="flex flex-col gap-2 border-t border-line pt-4">
                  {messages != null && (
                    <p className="flex items-center gap-2 text-sm text-fg-muted">
                      <Check className="size-4 text-brand" />
                      <span className="tabular font-medium text-fg">{compact(messages)}</span> messages
                    </p>
                  )}
                  {integrations != null && (
                    <p className="flex items-center gap-2 text-sm text-fg-muted">
                      <Check className="size-4 text-brand" />
                      <span className="tabular font-medium text-fg">{compact(integrations)}</span> integration credits
                    </p>
                  )}
                </div>
                <Button asChild variant={plan.monthlyPrice === 0 ? "secondary" : "primary"} className="mt-auto w-full">
                  <Link href="/welcome">{plan.buttonText ?? "Get Started"}</Link>
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
