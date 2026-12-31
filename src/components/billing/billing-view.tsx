"use client";

import * as React from "react";
import Link from "next/link";
import {
  CalendarDays,
  Check,
  Info,
  LifeBuoy,
  Mail,
  Receipt,
  Sparkles,
  TrendingUp,
  Undo2,
  X,
} from "lucide-react";
import type { BillingChangePreview, BillingHistoryEntry, BillingPlanId, BillingSummary, CreditBucket, DailyCreditUsage } from "@/types";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tag } from "@/components/ui/tag";
import { Tooltip } from "@/components/ui/tooltip";
import { useWorkspace } from "@/contexts/workspace-context";
import { cancelScheduledBillingChange, createBillingCheckout, getBillingHistory, getBillingSummary, previewBillingChange } from "@/lib/api/billing";
import { ACTIVE_WORKSPACE_KEY } from "@/lib/config/navigation";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { BILLING_TIERS, FREE_DAILY_CREDITS, FREE_WELCOME_CREDITS, formatMonthlyPriceUsd } from "../../../server/billing/catalog";
import { BYOK_CREDITS_PER_HOUR, roundCredits } from "../../../server/billing/runtimePricing";

type PaidPlanId = Exclude<BillingPlanId, "free">;
type FreeDialogMode = "info" | "cancel";

const BILLING_SUMMARY_CACHE_PREFIX = "bumpai:billing-summary:";
const BILLING_SUMMARY_CACHE_MAX_AGE_MS = 24 * 60 * 60_000;

interface CachedBillingSummary {
  cachedAt: number;
  summary: BillingSummary;
}

function readCachedBillingSummary(workspaceId: string): BillingSummary | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(`${BILLING_SUMMARY_CACHE_PREFIX}${workspaceId}`);
    if (!raw) return null;
    const cached = JSON.parse(raw) as Partial<CachedBillingSummary>;
    if (!cached.summary || typeof cached.cachedAt !== "number" || Date.now() - cached.cachedAt > BILLING_SUMMARY_CACHE_MAX_AGE_MS) {
      window.sessionStorage.removeItem(`${BILLING_SUMMARY_CACHE_PREFIX}${workspaceId}`);
      return null;
    }
    return cached.summary;
  } catch {
    window.sessionStorage.removeItem(`${BILLING_SUMMARY_CACHE_PREFIX}${workspaceId}`);
    return null;
  }
}

function writeCachedBillingSummary(workspaceId: string, summary: BillingSummary) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      `${BILLING_SUMMARY_CACHE_PREFIX}${workspaceId}`,
      JSON.stringify({ cachedAt: Date.now(), summary } satisfies CachedBillingSummary),
    );
  } catch {
    // Billing still works when browser storage is unavailable.
  }
}

interface CreditOption {
  credits: number;
  monthlyPrice: number;
}

interface PlanSelection extends CreditOption {
  planId: BillingPlanId;
  planName: string;
}

interface PlanDefinition {
  id: BillingPlanId;
  name: string;
  audience: string;
  basePrice: number;
  creditOptions?: CreditOption[];
  description: string;
  featured?: boolean;
  highlights: string[];
  included: string[];
  excluded: string[];
}

const PLANS: PlanDefinition[] = [
  {
    id: "free",
    name: "Free",
    audience: "Explore Bump AI",
    basePrice: 0,
    description: "Start building small projects without a payment method.",
    highlights: [`${FREE_WELCOME_CREDITS} welcome credits`, "Credits refresh every day"],
    included: [`${FREE_WELCOME_CREDITS} welcome credits at signup`, `${FREE_DAILY_CREDITS} free credits daily after signup`, "Publish on a Bump subdomain", "Community support"],
    excluded: ["Bring your own API key", "Custom domains", "Team workspace"],
  },
  {
    id: "solo",
    name: "Solo",
    audience: "For individual builders",
    basePrice: 5,
    creditOptions: BILLING_TIERS.filter((tier) => tier.planId === "solo").map((tier) => ({ credits: tier.credits, monthlyPrice: tier.monthlyPriceUsd })),
    description: "Build with Bump credits or connect your own AI provider key.",
    featured: true,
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
    basePrice: 10,
    creditOptions: BILLING_TIERS.filter((tier) => tier.planId === "team").map((tier) => ({ credits: tier.credits, monthlyPrice: tier.monthlyPriceUsd })),
    description: "Give your team one place to build, review, and ship apps.",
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

const creditFormatter = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2, roundingMode: "trunc" });

function formatCredits(credits: number): string {
  const amount = roundCredits(credits);
  return amount > 0 && amount < 0.01 ? "<0.01" : creditFormatter.format(amount);
}

function lastThirtyDays(usage: DailyCreditUsage[] | undefined, today: string): DailyCreditUsage[] {
  const byDate = new Map((usage ?? []).map((entry) => [entry.date, Math.max(0, entry.credits)]));
  return Array.from({ length: 30 }, (_, index) => {
    // Billing usage is grouped by UTC day; use the page's date on both renders.
    const date = new Date(`${today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - (29 - index));
    const key = date.toISOString().slice(0, 10);
    return { date: key, credits: byDate.get(key) ?? 0 };
  });
}

export function BillingView({ today, workspaceId }: { today: string; workspaceId?: string }) {
  const { activeWorkspaceId } = useWorkspace();
  const [persistedWorkspaceId, setPersistedWorkspaceId] = React.useState<string | null>(null);
  const [summary, setSummary] = React.useState<BillingSummary | null>(null);
  const [summaryError, setSummaryError] = React.useState<string | null>(null);
  const [summaryRetry, setSummaryRetry] = React.useState(0);
  const [history, setHistory] = React.useState<BillingHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = React.useState(false);
  const [cancelChangeLoading, setCancelChangeLoading] = React.useState(false);
  const [selectedPlan, setSelectedPlan] = React.useState<PlanSelection | null>(null);
  const [freeDialogMode, setFreeDialogMode] = React.useState<FreeDialogMode>("info");
  const [planDialogOpen, setPlanDialogOpen] = React.useState(false);
  const [selectedCredits, setSelectedCredits] = React.useState<Record<PaidPlanId, number>>({ solo: 100, team: 100 });
  const [checkoutLoading, setCheckoutLoading] = React.useState(false);
  const [usageTermsAccepted, setUsageTermsAccepted] = React.useState(false);
  const [changePreview, setChangePreview] = React.useState<BillingChangePreview | null>(null);
  const [previewLoading, setPreviewLoading] = React.useState(false);
  const previewRequestRef = React.useRef(0);
  // A period-end cancellation must not make the paid plan disappear from the
  // current-plan UI. Keep the last confirmed paid snapshot so a transient
  // billing/API response cannot make the plan cards briefly fall back to Free.
  const paidSummaryRef = React.useRef<BillingSummary | null>(null);

  React.useEffect(() => {
    setPersistedWorkspaceId(window.localStorage.getItem(ACTIVE_WORKSPACE_KEY));
  }, []);

  const billingWorkspaceId = workspaceId ?? activeWorkspaceId ?? persistedWorkspaceId;

  const normalizeSummary = React.useCallback((nextSummary: BillingSummary): BillingSummary => {
    const pendingFree = nextSummary.pendingChange?.planId === "free"
      && new Date(nextSummary.pendingChange.effectiveAt).getTime() > Date.now();
    const paidSnapshot = paidSummaryRef.current;
    if (pendingFree && nextSummary.planId === "free" && paidSnapshot?.planId && paidSnapshot.planId !== "free") {
      return {
        ...nextSummary,
        planId: paidSnapshot.planId,
        planName: paidSnapshot.planName,
        creditPeriod: paidSnapshot.creditPeriod,
        creditAllowance: paidSnapshot.creditAllowance,
        promotionalCreditAllowance: paidSnapshot.promotionalCreditAllowance,
        usage: paidSnapshot.usage,
        periodStart: paidSnapshot.periodStart ?? nextSummary.periodStart,
        periodEnd: paidSnapshot.periodEnd ?? nextSummary.periodEnd,
        dailyCreditAllowance: paidSnapshot.dailyCreditAllowance,
      };
    }
    if (nextSummary.planId && nextSummary.planId !== "free") paidSummaryRef.current = nextSummary;
    return nextSummary;
  }, []);

  React.useEffect(() => {
    if (!billingWorkspaceId) {
      setSummary(null);
      setSummaryError(null);
      paidSummaryRef.current = null;
      return;
    }
    paidSummaryRef.current = null;
    let cancelled = false;
    const cachedSummary = readCachedBillingSummary(billingWorkspaceId);
    setSummary(cachedSummary ? normalizeSummary(cachedSummary) : null);
    setSummaryError(null);
    setHistoryLoading(true);
    void getBillingSummary(billingWorkspaceId)
      .then((next) => {
        if (!cancelled) {
          const normalized = normalizeSummary(next);
          setSummary(normalized);
          writeCachedBillingSummary(billingWorkspaceId, normalized);
          setSummaryError(null);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          const message = error instanceof Error && error.message
            ? error.message
            : "The current plan could not be loaded.";
          setSummaryError(message);
          toast({ title: "Could not load billing", description: "Retry to load your current plan.", variant: "destructive" });
        }
      });
    void getBillingHistory(billingWorkspaceId)
      .then((historyResponse) => {
        if (!cancelled) setHistory(historyResponse.entries);
      })
      .catch(() => {
        if (!cancelled) toast({ title: "Could not load subscription history", description: "Please try again shortly.", variant: "destructive" });
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [billingWorkspaceId, normalizeSummary, summaryRetry]);

  const cancelScheduledChange = async () => {
    if (!billingWorkspaceId || !summary?.pendingChange) return;
    setCancelChangeLoading(true);
    try {
      await cancelScheduledBillingChange(billingWorkspaceId);
      const nextSummary = normalizeSummary(await getBillingSummary(billingWorkspaceId));
      setSummary(nextSummary);
      writeCachedBillingSummary(billingWorkspaceId, nextSummary);
      void getBillingHistory(billingWorkspaceId).then((nextHistory) => setHistory(nextHistory.entries));
      toast({ title: "Scheduled change canceled", description: "Your current plan will continue renewing normally." });
    } catch {
      toast({ title: "Could not cancel scheduled change", description: "Please try again shortly.", variant: "destructive" });
    } finally {
      setCancelChangeLoading(false);
    }
  };

  const currentPlanId = summary?.planId ?? "free";
  const billingReady = Boolean(summary);
  const billingInteractive = billingReady && !summaryError;
  const retrySummary = () => setSummaryRetry((value) => value + 1);
  const creditPeriod = summary?.creditPeriod ?? (currentPlanId === "free" ? "daily" : "monthly");
  const allowance = summary?.creditAllowance ?? summary?.dailyCreditAllowance ?? (currentPlanId === "free" ? FREE_DAILY_CREDITS : null);
  const promotionalAllowance = summary?.promotionalCreditAllowance ?? 0;
  const totalMonthlyAllowance = allowance == null ? null : allowance + promotionalAllowance;
  const creditsUsed = summary?.creditsUsed ?? summary?.creditsUsedToday ?? 0;
  const creditsRemaining = summary?.creditsRemaining ?? summary?.creditsRemainingToday ?? (allowance != null ? Math.max(0, allowance - creditsUsed) : null);
  const remainingPercent = totalMonthlyAllowance ? Math.min(100, Math.round(((creditsRemaining ?? 0) / totalMonthlyAllowance) * 100)) : 0;
  const chartData = React.useMemo(() => lastThirtyDays(summary?.dailyUsage, today), [summary?.dailyUsage, today]);

  const optimisticChangePreview = (planId: BillingPlanId, platformCredits: number): BillingChangePreview => {
    const rank: Record<BillingPlanId, number> = { free: 0, solo: 1, team: 2 };
    const currentPlan = PLANS.find((plan) => plan.id === currentPlanId);
    const targetPlan = PLANS.find((plan) => plan.id === planId);
    const currentOption = currentPlan?.creditOptions?.find((option) => option.credits === allowance);
    const targetOption = targetPlan?.creditOptions?.find((option) => option.credits === platformCredits);
    const currentPrice = currentOption?.monthlyPrice ?? currentPlan?.basePrice ?? 0;
    const targetPrice = targetOption?.monthlyPrice ?? targetPlan?.basePrice ?? 0;
    const immediate = rank[planId] > rank[currentPlanId]
      || targetPrice > currentPrice
      || platformCredits > (allowance ?? 0);
    const creditsAdded = immediate
      ? currentPlanId === "free"
        ? platformCredits
        : Math.max(0, platformCredits - (allowance ?? 0))
      : 0;

    return {
      changeType: immediate ? (currentPlanId === "free" ? "activation" : "upgrade") : "downgrade",
      effective: immediate ? "immediately_after_payment" : "period_end",
      chargeTodayEstimateUsd: immediate
        ? currentPlanId === "free"
          ? targetPrice
          : Math.max(0, targetPrice - currentPrice)
        : 0,
      creditsAdded,
      newBalance: Math.max(0, creditsRemaining ?? 0) + creditsAdded,
      nextRenewalAt: summary?.periodEnd ?? null,
      teamFeaturesActivate: planId === "team" && immediate,
      note: "Confirming the exact billing details…",
    };
  };

  const selectPlan = (planId: BillingPlanId, credits?: number, openDialog = false, dialogMode: FreeDialogMode = "info") => {
    const plan = PLANS.find((candidate) => candidate.id === planId);
    if (!plan) return;
    if (planId === "free") {
      setSelectedPlan({ planId, planName: plan.name, credits: FREE_DAILY_CREDITS, monthlyPrice: 0 });
      if (openDialog) {
        setFreeDialogMode(dialogMode);
        setUsageTermsAccepted(false);
        setPlanDialogOpen(true);
        loadChangePreview(planId, FREE_DAILY_CREDITS);
      }
      return;
    }
    const selectedAllowance = credits ?? selectedCredits[planId];
    const option = plan.creditOptions?.find((candidate) => candidate.credits === selectedAllowance) ?? plan.creditOptions?.[0];
    if (!option) return;
    setSelectedPlan({ planId, planName: plan.name, ...option });
    if (openDialog) {
      setUsageTermsAccepted(false);
      setPlanDialogOpen(true);
      loadChangePreview(planId, option.credits);
    }
  };

  const handleCancelPlan = () => {
    const pending = summary?.pendingChange;
    if (pending && (pending.kind === "cancellation" || pending.kind === "downgrade")) {
      void cancelScheduledChange();
      return;
    }
    selectPlan("free", undefined, true, "cancel");
  };

  const loadChangePreview = (planId: BillingPlanId, platformCredits: number) => {
    const previewRequest = ++previewRequestRef.current;
    setChangePreview(optimisticChangePreview(planId, platformCredits));
    if (!billingWorkspaceId) return;
    setPreviewLoading(true);
    void previewBillingChange({ planId, platformCredits, workspaceId: billingWorkspaceId })
      .then((preview) => {
        if (previewRequestRef.current === previewRequest) setChangePreview(preview);
      })
      .catch(() => {
        if (previewRequestRef.current === previewRequest) {
          toast({ title: "Could not confirm this change", description: "The displayed estimate may be updated at checkout.", variant: "info" });
        }
      })
      .finally(() => {
        if (previewRequestRef.current === previewRequest) setPreviewLoading(false);
      });
  };

  const confirmCheckout = async () => {
    if (!selectedPlan) return;
    if (selectedPlan.planId === "free" && freeDialogMode === "info") {
      setSelectedPlan(null);
      setPlanDialogOpen(false);
      return;
    }
    if (selectedPlan.planId !== "free" && !usageTermsAccepted) return;
    setCheckoutLoading(true);
    try {
      const url = await createBillingCheckout({
        planId: selectedPlan.planId,
        platformCredits: selectedPlan.credits,
        workspaceId: billingWorkspaceId ?? undefined,
      });
      if (!url) {
        toast({
          title: "Checkout is not connected yet",
          description: "The pricing UI is ready. Connect the billing checkout endpoint to accept plan changes.",
          variant: "info",
        });
        setPlanDialogOpen(false);
        return;
      }
      if (selectedPlan.planId === "free" && url.includes("change=scheduled")) {
        const nextSummary = normalizeSummary(await getBillingSummary(billingWorkspaceId ?? undefined));
        setSummary(nextSummary);
        if (billingWorkspaceId) writeCachedBillingSummary(billingWorkspaceId, nextSummary);
        void getBillingHistory(billingWorkspaceId ?? undefined).then((nextHistory) => setHistory(nextHistory.entries));
        setSelectedPlan(null);
        setPlanDialogOpen(false);
        toast({ title: "Free plan switch scheduled", description: `Your current plan stays active until ${formatBillingDate(nextSummary.pendingChange?.effectiveAt ?? nextSummary.periodEnd)}.` });
        return;
      }
      window.location.assign(url);
    } catch {
      toast({ title: "Could not start checkout", description: "Please try again shortly.", variant: "destructive" });
    } finally {
      setCheckoutLoading(false);
    }
  };

  const visualSelectedPlanId = selectedPlan?.planId ?? currentPlanId;
  const pendingChange = summary?.pendingChange ?? null;
  const freeSwitchScheduled = pendingChange?.planId === "free"
    && (pendingChange.kind === "cancellation" || pendingChange.kind === "downgrade");

  return (
    <div className="flex flex-col gap-10">
      <section className="grid gap-5 lg:grid-cols-2" aria-label="Current plan and usage">
        {billingReady ? (
          <CurrentPlanPanel
            planName={summary?.planName ?? "Free"}
            creditPeriod={creditPeriod}
            allowance={allowance}
            promotionalAllowance={promotionalAllowance}
            creditsRemaining={creditsRemaining}
            creditsReserved={summary?.creditsReserved ?? 0}
            remainingPercent={remainingPercent}
            onUpgrade={() => document.getElementById("plan-options")?.scrollIntoView({ behavior: "smooth", block: "start" })}
          />
        ) : summaryError ? (
          <BillingErrorPanel message={summaryError} onRetry={retrySummary} />
        ) : (
          <BillingLoadingPanel label="Loading your current plan…" />
        )}
        <UsagePanel data={chartData} />
      </section>

      {summary?.creditBuckets?.length ? <CreditBreakdown buckets={summary.creditBuckets} /> : null}

      <BillingHistory entries={history} loading={historyLoading} pendingChange={summary?.pendingChange ?? null} currentPlanId={currentPlanId} currentPlanName={summary?.planName ?? "Current plan"} onCancel={cancelScheduledChange} onCancelPlan={handleCancelPlan} cancelLoading={cancelChangeLoading} />

      <section aria-labelledby="change-plan-heading" className="flex flex-col gap-6">
        <div>
          <h2 id="change-plan-heading" className="text-xl font-semibold tracking-tight text-fg">Change your plan</h2>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-fg-muted">
            Free includes {FREE_DAILY_CREDITS} daily credits. Paid plans include BYOK and monthly credits. Solo costs $5 per 100 credits and Team costs $10 per 100 credits. Credits remain available for two months from grant.
          </p>
        </div>

        <div id="plan-options" className="grid scroll-mt-6 items-stretch gap-5 lg:grid-cols-3" role="radiogroup" aria-label="Billing plans">
          {summaryError ? (
            <div className="lg:col-span-3"><BillingErrorPanel message="Plan status is unavailable. Retry to enable plan changes." onRetry={retrySummary} /></div>
          ) : null}
          {PLANS.map((plan) => (
            <PlanCard
              key={plan.id}
              plan={plan}
              current={billingReady && currentPlanId === plan.id}
              selected={billingReady && visualSelectedPlanId === plan.id}
              disabled={!billingInteractive}
              scheduledChange={plan.id === "free" ? freeSwitchScheduled : false}
              currentAllowance={allowance}
              selectedCredits={plan.id === "free" ? undefined : selectedCredits[plan.id]}
              onCreditsChange={(credits) => {
                if (plan.id === "free") return;
                setSelectedCredits((current) => ({ ...current, [plan.id]: credits }));
                setSelectedPlan((current) => {
                  if (current?.planId !== plan.id) return current;
                  const option = plan.creditOptions?.find((candidate) => candidate.credits === credits);
                  return option ? { planId: plan.id, planName: plan.name, ...option } : current;
                });
              }}
              onSelect={() => selectPlan(plan.id)}
              onContinue={() => selectPlan(plan.id, plan.id === "free" ? undefined : selectedCredits[plan.id], true, plan.id === "free" ? "info" : "cancel")}
            />
          ))}
        </div>

      </section>

      <div className="flex flex-col items-center justify-between gap-4 rounded-lg border border-line bg-surface-1 px-6 py-5 sm:flex-row">
        <p className="text-sm text-fg-muted">Need help choosing a plan or have a billing question?</p>
        <div className="flex items-center gap-2">
          <Button asChild variant="secondary"><Link href="/contact"><Mail /> Contact sales</Link></Button>
          <Button asChild variant="ghost"><Link href="/support"><LifeBuoy /> Support center</Link></Button>
        </div>
      </div>

      <Dialog
        open={planDialogOpen}
        onOpenChange={(open) => {
          setPlanDialogOpen(open);
          if (!open) setUsageTermsAccepted(false);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{selectedPlan?.planId === "free"
              ? freeDialogMode === "cancel" ? "Are you sure you want to cancel your plan?" : "Free starts after expiry"
              : `Change to ${selectedPlan?.planName ?? "a paid plan"}?`}</DialogTitle>
            <DialogDescription>
              {selectedPlan?.planId === "free"
                ? freeDialogMode === "cancel"
                  ? "Nothing changes today. Your current plan remains active until the end of this billing period, then Free begins automatically."
                  : "Free cannot start immediately. Your current paid plan must remain active until its billing period expires."
                : changePreview?.effective === "period_end"
                  ? "Your current plan stays active until the end of this billing period."
                  : "We’ll take you to secure checkout. Your plan changes after payment is confirmed."}
            </DialogDescription>
          </DialogHeader>
          {selectedPlan && selectedPlan.planId === "free" ? (
            <div className="rounded-lg border border-line bg-surface-2 p-4">
              <p className="text-sm font-medium text-fg">{freeDialogMode === "cancel" ? "Cancel at the end of this billing period" : "Your paid plan remains active"}</p>
              <p className="mt-1 text-sm leading-6 text-fg-muted">
                Your current plan stays active until {formatBillingDate(summary?.periodEnd ?? null)}. It changes to Free after that date, with {FREE_DAILY_CREDITS} build credits each day. BYOK, custom domains, and team workspace features are not included.
              </p>
            </div>
          ) : null}
          {selectedPlan?.planId !== "free" && previewLoading && !changePreview ? (
            <div className="rounded-lg border border-line bg-surface-2 p-4 text-sm text-fg-muted">Calculating your upgrade details…</div>
          ) : selectedPlan?.planId !== "free" && changePreview ? (
            <div className="grid gap-3 rounded-lg border border-line bg-surface-2 p-4 sm:grid-cols-2">
              <PreviewItem label="Due today" value={changePreview.effective === "period_end" ? "$0.00" : `About $${changePreview.chargeTodayEstimateUsd.toFixed(2)}`} />
              <PreviewItem label="Credits added" value={formatCredits(changePreview.creditsAdded)} />
              <PreviewItem label="Balance after change" value={`${formatCredits(changePreview.newBalance)} credits`} />
              <PreviewItem label="Next renewal" value={formatBillingDate(changePreview.nextRenewalAt)} />
              <PreviewItem label="Team features" value={changePreview.teamFeaturesActivate ? "Activate after payment" : "No change"} />
              <p className="text-xs leading-5 text-fg-subtle sm:col-span-2">{changePreview.note}</p>
            </div>
          ) : null}
          {selectedPlan && selectedPlan.planId !== "free" ? (
            <div className="rounded-lg border border-line bg-surface-1 p-4">
              <div className="flex items-start gap-3">
                <Info className="mt-0.5 size-4 shrink-0 text-brand-text" />
                <div>
                  <p className="text-sm font-semibold text-fg">Usage-based credit terms</p>
                  <div className="mt-1.5 space-y-1.5 text-xs leading-5 text-fg-muted">
                    <p>
                      With the Platform Key, credit consumption varies with the selected model, tokens processed, and current model pricing.
                    </p>
                    <p>
                      With BYOK, credits cover active agent infrastructure and runtime. Usage rates may be revised in the future as model-provider pricing or infrastructure costs change.
                    </p>
                    <p>
                      Unused paid monthly and upgrade credits roll over and expire two months after their purchase date. Credits closest to expiry are used first.
                    </p>
                    <p className="text-fg-subtle">
                      Usage examples are estimates, not permanent guarantees. The current rate shown when you use the service will apply to that usage.
                    </p>
                  </div>
                </div>
              </div>
              <label htmlFor="accept-usage-terms" className="mt-4 flex cursor-pointer items-start gap-2.5 border-t border-line pt-4 text-sm leading-5 text-fg-muted">
                <Checkbox
                  id="accept-usage-terms"
                  checked={usageTermsAccepted}
                  onCheckedChange={(checked) => setUsageTermsAccepted(checked === true)}
                  aria-describedby="usage-terms-acknowledgement"
                />
                <span id="usage-terms-acknowledgement">
                  I understand that credit consumption can vary and that future usage rates may change.
                </span>
              </label>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setPlanDialogOpen(false)}>Cancel</Button>
            <Button
              type="button"
              loading={checkoutLoading}
              disabled={selectedPlan?.planId !== "free" && !usageTermsAccepted}
              onClick={confirmCheckout}
            >
              {selectedPlan?.planId === "free"
                ? freeDialogMode === "cancel" ? "Cancel plan" : "Got it"
                : changePreview?.effective === "period_end" ? "Schedule change" : "Continue to checkout"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function formatBillingDate(value: string | null): string {
  if (!value) return "Set by Stripe";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(value));
}

function PreviewItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-fg-subtle">{label}</p>
      <p className="mt-0.5 text-sm font-semibold text-fg">{value}</p>
    </div>
  );
}

const CREDIT_SOURCE_LABELS: Record<CreditBucket["source"], string> = {
  daily: "Daily credits",
  monthly: "Monthly credits",
  addon: "Credit add-on",
  topup: "Purchased top-up",
  bonus: "Bonus credits",
  promotion: "Promotional credits",
  refund: "Refunded credits",
  upgrade_delta: "Upgrade credits",
};

function CreditBreakdown({ buckets }: { buckets: CreditBucket[] }) {
  return (
    <section className="rounded-lg border border-line bg-surface-1 p-5" aria-labelledby="credit-breakdown-heading">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 id="credit-breakdown-heading" className="font-semibold text-fg">What makes up your balance</h2>
          <p className="mt-1 text-sm text-fg-muted">Credits closest to expiry are used first. Paid monthly credits expire two months after purchase.</p>
        </div>
        <Tag variant="outline">Shared workspace balance</Tag>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {buckets.map((bucket) => (
          <div key={`${bucket.source}-${bucket.expiresAt ?? "none"}`} className="rounded-lg border border-line bg-surface-2 p-3">
            <p className="text-xs text-fg-subtle">{CREDIT_SOURCE_LABELS[bucket.source]}</p>
            <p className="mt-1 text-lg font-semibold tabular text-fg">{formatCredits(bucket.remaining)}</p>
            <p className="mt-1 text-xs text-fg-subtle">{bucket.expiresAt ? `Expires ${formatBillingDate(bucket.expiresAt)}` : "No scheduled expiry"}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

function BillingHistory({
  entries,
  loading,
  pendingChange,
  currentPlanId,
  currentPlanName,
  onCancel,
  onCancelPlan,
  cancelLoading,
}: {
  entries: BillingHistoryEntry[];
  loading: boolean;
  pendingChange: BillingSummary["pendingChange"];
  currentPlanId: BillingPlanId;
  currentPlanName: string;
  onCancel: () => void;
  onCancelPlan: () => void;
  cancelLoading: boolean;
}) {
  const pendingTargetName = pendingChange?.planId
    ? pendingChange.planId[0].toUpperCase() + pendingChange.planId.slice(1)
    : "plan";
  const pendingChangeLabel = pendingTargetName === "Free"
    ? "Free switch scheduled"
    : `${pendingTargetName} plan change scheduled`;

  return (
    <section className="rounded-xl border border-line bg-surface-1 p-5 shadow-card sm:p-6" aria-labelledby="billing-history-heading">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2"><Receipt className="size-4 text-brand-text" /><h2 id="billing-history-heading" className="font-semibold text-fg">Subscription history</h2></div>
          <p className="mt-1 text-sm text-fg-muted">Plans, payments, credits, and billing periods for this workspace.</p>
        </div>
      </div>
      {pendingChange ? (
        <div className="mt-5 flex flex-col gap-3 rounded-lg border border-line bg-surface-2 p-4 sm:flex-row sm:items-center sm:justify-between" aria-live="polite">
          <p className="text-sm leading-6 text-fg-muted">
            {pendingChangeLabel} for <span className="font-medium text-fg">{formatBillingDate(pendingChange.effectiveAt)}</span>. {currentPlanName} remains active until then.
          </p>
          {pendingChange.kind === "cancellation" || pendingChange.kind === "downgrade" ? (
            <Button type="button" variant="outline" size="sm" loading={cancelLoading} onClick={onCancel} className="shrink-0">
              <Undo2 /> Undo cancellation
            </Button>
          ) : null}
        </div>
      ) : currentPlanId !== "free" ? (
        <div className="mt-5 flex justify-end">
          <Button type="button" variant="outline" size="sm" onClick={onCancelPlan}>
            Cancel plan
          </Button>
        </div>
      ) : null}
      {loading ? <p className="mt-5 text-sm text-fg-muted">Loading billing history…</p> : entries.length === 0 ? (
        <p className="mt-5 rounded-lg border border-dashed border-line p-4 text-sm text-fg-muted">No paid invoices have been recorded yet.</p>
      ) : (
        <div className="mt-5 overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="bg-surface-2 text-xs uppercase tracking-wide text-fg-subtle">
              <tr><th className="px-4 py-3 font-medium">Plan</th><th className="px-4 py-3 font-medium">Purchased</th><th className="px-4 py-3 font-medium">Period</th><th className="px-4 py-3 font-medium">Credits</th><th className="px-4 py-3 text-right font-medium">Paid</th><th className="px-4 py-3 font-medium">Status</th></tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id} className="border-t border-line text-fg">
                  <td className="px-4 py-3"><span className="font-medium">{entry.planName}</span><span className="mt-0.5 block text-xs text-fg-subtle">{formatCredits(entry.creditAllowance)} monthly credits</span></td>
                  <td className="px-4 py-3 text-fg-muted">{formatBillingDate(entry.purchasedAt)}</td>
                  <td className="px-4 py-3 text-fg-muted">{entry.periodStart && entry.periodEnd ? `${formatBillingDate(entry.periodStart)} – ${formatBillingDate(entry.periodEnd)}` : "—"}</td>
                  <td className="px-4 py-3 tabular">{entry.creditsGranted == null ? "—" : `+${formatCredits(entry.creditsGranted)}`}</td>
                  <td className="px-4 py-3 text-right tabular">{formatMoney(entry.amountPaidMinor, entry.currency)}</td>
                  <td className="px-4 py-3"><span className={cn("rounded-full px-2 py-1 text-xs font-medium", entry.status === "paid" ? "bg-success/10 text-success" : "bg-surface-2 text-fg-muted")}>{entry.status}</span>{entry.invoiceUrl ? <a className="ml-2 text-xs text-brand-text underline" href={entry.invoiceUrl} target="_blank" rel="noreferrer">Invoice</a> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function formatMoney(amountMinor: number, currency: string): string {
  return new Intl.NumberFormat(undefined, { style: "currency", currency: currency.toUpperCase() }).format(Math.max(0, amountMinor) / 100);
}

function CurrentPlanPanel({
  planName,
  creditPeriod,
  allowance,
  promotionalAllowance,
  creditsRemaining,
  creditsReserved,
  remainingPercent,
  onUpgrade,
}: {
  planName: string;
  creditPeriod: "daily" | "monthly";
  allowance: number | null;
  promotionalAllowance: number;
  creditsRemaining: number | null;
  creditsReserved: number;
  remainingPercent: number;
  onUpgrade: () => void;
}) {
  return (
    <div className="rounded-xl border border-line bg-surface-1 p-5 shadow-card sm:p-6">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="grid size-11 place-items-center rounded-xl bg-gradient-to-br from-brand via-fuchsia-500 to-orange-400 text-white shadow-sm">
            <Sparkles className="size-5" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-semibold text-fg">Bump {planName}</h2>
              <Tag variant="strong">Current</Tag>
            </div>
            <p className="mt-0.5 text-sm text-fg-subtle">{planName === "Free" ? "Free usage included" : "BYOK supported"}</p>
          </div>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onUpgrade}>Manage</Button>
      </div>

      <div className="mt-6 overflow-hidden rounded-lg border border-line bg-surface-2">
        <div className="p-4">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="font-semibold text-fg">Available credits</span>
            <span className="font-semibold tabular text-fg">{creditsRemaining == null ? "—" : formatCredits(creditsRemaining)}</span>
          </div>
          <Progress value={remainingPercent} className="mt-3 h-2.5" />
          <p className="mt-3 text-sm text-fg-muted">
            {allowance != null ? creditPeriod === "daily"
              ? `${formatCredits(allowance)} credits included each day`
              : promotionalAllowance > 0
                ? `${formatCredits(allowance + promotionalAllowance)} credits this month (${formatCredits(allowance)} included + ${formatCredits(promotionalAllowance)} promotional)`
                : `${formatCredits(allowance)} credits included this month`
              : "Usage allowance unavailable"}
          </p>
          {creditsReserved > 0 && (
            <p className="mt-1 text-xs text-fg-subtle">{formatCredits(creditsReserved)} credits temporarily held for builds</p>
          )}
        </div>
        <div className="border-t border-line px-4 py-3.5">
          <div>
            <p className="flex items-center gap-1.5 text-sm font-medium text-fg">
              {creditPeriod === "daily" ? "Daily build credits" : "Monthly Bump credits"}
              <Info className="size-3.5 text-fg-subtle" />
            </p>
            <p className="mt-0.5 text-xs text-fg-subtle">
              {creditPeriod === "daily" ? "Refreshes at midnight UTC" : "Unused paid credits expire two months after purchase"}
            </p>
          </div>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between gap-4 rounded-lg border border-line px-4 py-3.5">
        <div>
          <p className="text-sm font-semibold text-fg">Need more credits?</p>
          <p className="mt-0.5 text-sm text-fg-muted">Upgrade your plan for more credits.</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onUpgrade}>Upgrade plan</Button>
      </div>
    </div>
  );
}

function BillingLoadingPanel({ label }: { label: string }) {
  return (
    <div className="flex min-h-48 items-center justify-center rounded-xl border border-line bg-surface-1 p-6 text-sm text-fg-muted" aria-live="polite">
      {label}
    </div>
  );
}

function BillingErrorPanel({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex min-h-48 flex-col items-center justify-center gap-3 rounded-xl border border-line bg-surface-1 p-6 text-center" role="alert">
      <p className="text-sm text-fg-muted">{message}</p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>Retry</Button>
    </div>
  );
}

function UsagePanel({ data }: { data: DailyCreditUsage[] }) {
  const [rangeDays, setRangeDays] = React.useState<7 | 30>(30);
  const [showDetails, setShowDetails] = React.useState(false);
  const visibleData = data.slice(-rangeDays);
  const maxValue = Math.max(...visibleData.map((entry) => entry.credits), 1);
  const total = visibleData.reduce((sum, entry) => sum + entry.credits, 0);
  const points = visibleData
    .map((entry, index) => {
      const x = visibleData.length === 1 ? 0 : (index / (visibleData.length - 1)) * 100;
      const y = 36 - (entry.credits / maxValue) * 30;
      return `${x},${y}`;
    })
    .join(" ");
  const firstLabel = new Date(`${visibleData[0]?.date}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

  return (
    <div className="flex min-w-0 flex-col rounded-xl border border-line bg-surface-1 p-5 shadow-card sm:p-6">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <TrendingUp className="size-4 text-brand-text" />
          <h2 className="font-semibold text-fg">Usage</h2>
        </div>
        <Select value={String(rangeDays)} onValueChange={(value) => setRangeDays(Number(value) as 7 | 30)}>
          <SelectTrigger className="h-8 w-[148px] bg-surface-1" aria-label="Usage date range">
            <CalendarDays className="size-4 text-fg-subtle" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="7">Last 7 days</SelectItem>
            <SelectItem value="30">Last 30 days</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <figure className="mt-6">
        <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-28 w-full" role="img" aria-label={`Daily credit usage for the last ${rangeDays} days. ${formatCredits(total)} credits used.`}>
          <line x1="0" y1="36" x2="100" y2="36" className="stroke-line-strong" strokeWidth="0.5" />
          <polyline points={points} fill="none" className="stroke-brand" strokeWidth="1.25" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
        <figcaption className="flex justify-between text-xs text-fg-subtle"><span>{firstLabel}</span><span>Today</span></figcaption>
      </figure>

      <div className="mt-7 border-t border-line pt-5">
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm font-semibold text-fg">Last {rangeDays} days</p>
          <p className="text-sm font-semibold tabular text-fg">{formatCredits(total)} credits</p>
        </div>
        <div className="mt-3 flex items-center justify-between gap-4 text-sm text-fg-muted">
          <span>Daily builder usage</span>
          <span className="tabular">{visibleData.filter((entry) => entry.credits > 0).length} active days</span>
        </div>
      </div>

      {showDetails && (
        <div className="mt-4 max-h-44 overflow-y-auto rounded-lg border border-line bg-surface-2">
          {[...visibleData].reverse().map((entry) => (
            <div key={entry.date} className="flex items-center justify-between gap-4 border-b border-line px-3 py-2.5 text-sm last:border-b-0">
              <span className="text-fg-muted">
                {new Date(`${entry.date}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })}
              </span>
              <span className="font-medium tabular text-fg">{formatCredits(entry.credits)} credits</span>
            </div>
          ))}
        </div>
      )}

      <Button type="button" variant="outline" size="sm" className="mt-5 w-fit self-start" onClick={() => setShowDetails((visible) => !visible)}>
        {showDetails ? "Hide usage details" : "More usage details"}
      </Button>
    </div>
  );
}

function PlanCard({
  plan,
  current,
  selected,
  currentAllowance,
  selectedCredits,
  onCreditsChange,
  onSelect,
  onContinue,
  scheduledChange,
  disabled = false,
}: {
  plan: PlanDefinition;
  current: boolean;
  selected: boolean;
  currentAllowance: number | null;
  selectedCredits?: number;
  onCreditsChange: (credits: number) => void;
  onSelect: () => void;
  onContinue: () => void;
  scheduledChange?: boolean;
  disabled?: boolean;
}) {
  const selectedOption = plan.creditOptions?.find((option) => option.credits === selectedCredits) ?? plan.creditOptions?.[0];
  const displayedPrice = selectedOption?.monthlyPrice ?? plan.basePrice;
  const isCurrentConfiguration = current && (plan.id === "free" || currentAllowance == null || currentAllowance === selectedOption?.credits);
  const isSelectedCurrentConfiguration = isCurrentConfiguration && selected;
  const isScheduledConfiguration = Boolean(scheduledChange && plan.id === "free");
  const isDisabledConfiguration = disabled || isSelectedCurrentConfiguration || isScheduledConfiguration;

  const selectFromKeyboard = (event: React.KeyboardEvent<HTMLElement>) => {
    if (isDisabledConfiguration || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    onSelect();
  };

  return (
    <article
      className={cn(
        "relative flex min-h-full flex-col overflow-hidden rounded-xl border bg-surface-2 shadow-card transition-[border-color,box-shadow]",
        "border-line hover:border-line-strong",
        !isDisabledConfiguration && "cursor-pointer",
      )}
      role="radio"
      aria-checked={selected}
      aria-disabled={isDisabledConfiguration}
      tabIndex={isDisabledConfiguration ? -1 : 0}
      onClick={isDisabledConfiguration ? undefined : onSelect}
      onKeyDown={selectFromKeyboard}
    >
      {plan.featured && <Tag variant="brand" className="absolute right-5 top-5">Most popular</Tag>}
      <div className="rounded-b-xl bg-surface-1 p-6 shadow-card">
        <p className="text-xs font-medium uppercase tracking-wide text-fg-subtle">{plan.audience}</p>
        <h3 className="mt-1 text-xl font-semibold text-fg">{plan.name}</h3>
        <p className="mt-2 min-h-10 text-sm leading-5 text-fg-muted">{plan.description}</p>

        <div className="mt-5 flex items-end gap-1">
          <span className="text-4xl font-semibold tracking-tight tabular text-fg">${formatMonthlyPriceUsd(displayedPrice)}</span>
          <span className="pb-1 text-sm text-fg-subtle">/month</span>
        </div>
        {selectedOption ? (
          <p className="mt-1 text-sm text-fg-subtle">Billed monthly</p>
        ) : (
          <p className="mt-1 text-sm text-fg-subtle">No payment method required</p>
        )}

        {plan.creditOptions && selectedOption && (
          <Select disabled={disabled} value={String(selectedOption.credits)} onValueChange={(value) => onCreditsChange(Number(value))}>
            <SelectTrigger className="mt-5 h-10 bg-surface-1" aria-label={`${plan.name} monthly credit allowance`}>
              <SelectValue>
                <span className="flex w-full min-w-0 items-center justify-between gap-2">
                  <span className="truncate">{formatCredits(selectedOption.credits)} monthly credits</span>
                  <span className="ml-auto shrink-0 tabular text-right">${formatMonthlyPriceUsd(selectedOption.monthlyPrice)}/mo</span>
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {plan.creditOptions.map((option) => (
                <SelectItem key={option.credits} value={String(option.credits)} className="[&>span:first-child]:w-full">
                  <span className="flex w-full items-center gap-3">
                    <span className="flex-1">{formatCredits(option.credits)} monthly credits</span>
                    <span className="shrink-0 tabular text-right">${formatMonthlyPriceUsd(option.monthlyPrice)}/mo</span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        <Button
          type="button"
          className="mt-4 w-full"
          variant={isSelectedCurrentConfiguration ? "secondary" : selected || plan.featured ? "primary" : "outline"}
          disabled={isDisabledConfiguration}
          onClick={(event) => {
            event.stopPropagation();
            if (isCurrentConfiguration) onSelect();
            else onContinue();
          }}
          aria-pressed={selected}
        >
          {disabled
            ? "Loading plan status…"
            : isScheduledConfiguration
            ? "Free switch scheduled"
            : isSelectedCurrentConfiguration
            ? "Current plan"
            : selected
              ? `${plan.name} selected — continue`
              : isCurrentConfiguration
                ? `Select ${plan.name}`
              : plan.id === "free"
                ? "Switch to Free"
                : current
                  ? "Change credits"
                  : `Choose ${plan.name}`}
        </Button>
      </div>

      <div className="flex flex-1 flex-col p-6">
        <div className="flex flex-wrap gap-2 border-b border-line pb-5">
          {plan.highlights.map((highlight) => <Tag key={highlight} variant="strong">{highlight}</Tag>)}
        </div>
        <div className="mt-5 flex flex-col gap-3">
          {plan.included.map((feature) => {
            const explainsByokRuntime = feature === "Bring your own AI key";
            return (
              <p key={feature} className="flex items-start gap-2 text-sm text-fg-muted">
                <Check className="mt-0.5 size-4 shrink-0 text-brand" />
                <span>{feature}</span>
                {explainsByokRuntime ? (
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
            <p key={feature} className="flex items-start gap-2 text-sm text-fg-subtle"><X className="mt-0.5 size-4 shrink-0" /><span>{feature} not included</span></p>
          ))}
        </div>
      </div>
    </article>
  );
}
