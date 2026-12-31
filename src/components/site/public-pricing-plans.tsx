"use client";

import * as React from "react";
import { Check, ChevronDown, Info, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tag } from "@/components/ui/tag";
import { Tooltip } from "@/components/ui/tooltip";
import { BILLING_TIERS, FREE_DAILY_CREDITS, FREE_WELCOME_CREDITS, formatMonthlyPriceUsd } from "../../../server/billing/catalog";
import { BYOK_CREDITS_PER_HOUR } from "../../../server/billing/runtimePricing";

interface CreditOption {
  credits: number;
  monthlyPrice: number;
}

interface PublicPlan {
  id: "free" | "solo" | "team";
  name: string;
  audience: string;
  description: string;
  featured?: boolean;
  creditOptions?: CreditOption[];
  highlights: string[];
  included: string[];
  excluded: string[];
}

const PLANS: PublicPlan[] = [
  {
    id: "free",
    name: "Free",
    audience: "Explore Bump AI",
    description: "Start building small projects without a payment method.",
    highlights: [`${FREE_WELCOME_CREDITS} welcome credits`, "Credits refresh every day"],
    included: [`${FREE_WELCOME_CREDITS} welcome credits at signup`, `${FREE_DAILY_CREDITS} free credits daily after signup`, "Publish on a Bump subdomain", "Community support"],
    excluded: ["Bring your own API key", "Custom domains", "Team workspace"],
  },
  {
    id: "solo",
    name: "Solo",
    audience: "For individual builders",
    description: "Build with Bump credits or connect your own AI provider key.",
    featured: true,
    creditOptions: BILLING_TIERS.filter((tier) => tier.planId === "solo").map((tier) => ({ credits: tier.credits, monthlyPrice: tier.monthlyPriceUsd })),
    highlights: ["1 user"],
    included: [
      "All Free features",
      "Monthly Bump credits",
      "Publish unlimited sites on Bump subdomains",
      "Bring your own AI key",
      "Custom domains",
      "View-only project invitations",
    ],
    excluded: ["Team workspace and member roles"],
  },
  {
    id: "team",
    name: "Team",
    audience: "For teams building together",
    description: "Give your team one place to build, review, and ship apps.",
    creditOptions: BILLING_TIERS.filter((tier) => tier.planId === "team").map((tier) => ({ credits: tier.credits, monthlyPrice: tier.monthlyPriceUsd })),
    highlights: ["No per-seat fees"],
    included: [
      "All Solo features, plus",
      "Invite teammates to build and edit",
      "One shared credit balance",
      "Admin, editor, and viewer roles",
      "Per-member credit limits",
      "Control who can publish",
      "Priority Support",
    ],
    excluded: [],
  },
];

const formatCredits = (credits: number) => new Intl.NumberFormat("en-US").format(credits);

export function PublicPricingPlans() {
  const [selectedCredits, setSelectedCredits] = React.useState<Record<string, number>>({ solo: 100, team: 100 });

  return (
    <div className="mt-14 grid items-stretch gap-5 lg:grid-cols-3">
      {PLANS.map((plan) => {
        const selectedOption = plan.creditOptions?.find((option) => option.credits === selectedCredits[plan.id]) ?? plan.creditOptions?.[0];
        const monthlyPrice = selectedOption?.monthlyPrice ?? 0;

        return (
          <article key={plan.id} className="relative flex min-h-full flex-col overflow-hidden rounded-xl border border-line bg-surface-2 shadow-card">
            {plan.featured && <Tag variant="brand" className="absolute right-5 top-5">Most popular</Tag>}

            <div className="rounded-b-xl bg-surface-1 p-6 shadow-card sm:p-7">
              <p className="text-xs font-medium uppercase tracking-wide text-fg-subtle">{plan.audience}</p>
              <h2 className="mt-1 text-2xl font-semibold tracking-tight text-fg">{plan.name}</h2>
              <p className="mt-2 min-h-12 text-sm leading-5 text-fg-muted">{plan.description}</p>

              <div className="mt-5 flex items-end gap-1">
                <span className="text-5xl font-semibold tracking-[-0.05em] tabular-nums text-fg">${formatMonthlyPriceUsd(monthlyPrice)}</span>
                <span className="pb-1 text-sm text-fg-subtle">/month</span>
              </div>

              {selectedOption ? (
                <p className="mt-1 text-sm text-fg-subtle">Billed monthly</p>
              ) : (
                <p className="mt-1 text-sm text-fg-subtle">No payment method required</p>
              )}

              {selectedOption && plan.creditOptions && (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={`${plan.name} monthly credit allowance`}
                      className="mt-5 flex h-11 w-full min-w-0 items-center gap-3 rounded-md border border-line-strong bg-surface-1 px-3 text-sm text-fg transition-colors hover:border-fg-disabled focus-visible:outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand"
                    >
                      <span className="min-w-0 flex-1 truncate text-left">{formatCredits(selectedOption.credits)} monthly credits</span>
                      <span className="shrink-0 tabular-nums">${formatMonthlyPriceUsd(selectedOption.monthlyPrice)}/mo</span>
                      <ChevronDown className="size-4 shrink-0 text-fg-subtle" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="max-h-72 w-[var(--radix-dropdown-menu-trigger-width)] max-w-[calc(100vw-2rem)] overflow-y-auto"
                  >
                    <DropdownMenuRadioGroup
                      value={String(selectedOption.credits)}
                      onValueChange={(value) => setSelectedCredits((current) => ({ ...current, [plan.id]: Number(value) }))}
                    >
                      {plan.creditOptions.map((option) => (
                        <DropdownMenuRadioItem key={option.credits} value={String(option.credits)} className="min-w-0">
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="min-w-0 flex-1 truncate">{formatCredits(option.credits)} monthly credits</span>
                            <span className="shrink-0 tabular-nums">${formatMonthlyPriceUsd(option.monthlyPrice)}/mo</span>
                          </span>
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}

              <Button
                asChild
                className="mt-4 w-full"
                variant={plan.featured ? "primary" : "outline"}
              >
                <a href="/welcome">Get started</a>
              </Button>
            </div>

            <div className="flex flex-1 flex-col p-6 sm:p-7">
              <div className="flex min-h-10 flex-wrap content-start gap-2 border-b border-line pb-5">
                {plan.highlights.map((highlight) => <Tag key={highlight} variant="strong">{highlight}</Tag>)}
              </div>
              <div className="mt-5 flex flex-col gap-3">
                {plan.included.map((feature) => {
                  const byokRuntime = feature === "Bring your own AI key";
                  return (
                    <p key={feature} className="flex items-start gap-2 text-sm leading-5 text-fg-muted">
                      <Check className="mt-0.5 size-4 shrink-0 text-brand" />
                      <span>{feature}</span>
                      {byokRuntime ? (
                        <Tooltip
                          label={`Your provider bills for model usage. Build compute uses ${BYOK_CREDITS_PER_HOUR} credits per active hour, prorated by time. Idle editor time uses no credits.`}
                          side="top"
                        >
                          <button
                            type="button"
                            aria-label="How BYOK billing works"
                            className="mt-0.5 shrink-0 rounded text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                          >
                            <Info className="size-3.5" />
                          </button>
                        </Tooltip>
                      ) : null}
                    </p>
                  );
                })}
                {plan.excluded.map((feature) => (
                  <p key={feature} className="flex items-start gap-2 text-sm leading-5 text-fg-subtle">
                    <X className="mt-0.5 size-4 shrink-0" />
                    <span>{feature} not included</span>
                  </p>
                ))}
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}
