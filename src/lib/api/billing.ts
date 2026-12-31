import { FREE_DAILY_CREDITS } from "../../../server/billing/catalog";
import type { BillingChangePreview, BillingHistoryResponse, BillingPlanId, BillingSummary, DailyCreditUsage, PricingPlan } from "@/types";
import { apiClient, withFallback } from "./client";

function localDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function emptyDailyUsage(): DailyCreditUsage[] {
  return Array.from({ length: 30 }, (_, index) => {
    const date = new Date();
    date.setHours(12, 0, 0, 0);
    date.setDate(date.getDate() - (29 - index));
    return { date: localDateKey(date), credits: 0 };
  });
}

/**
 * Billing (docs/pages/web-app/billing.md). Plan structure and usage are
 * backend-owned and deferred (client_requirements §5.16) — no plans/usage are
 * fabricated; they render empty until connected.
 */
export function getBillingPlans(): Promise<PricingPlan[]> {
  return withFallback(() => apiClient.get<PricingPlan[]>("/api/billing/plans"), []);
}

export function getBillingSummary(workspaceId?: string): Promise<BillingSummary> {
  const qs = workspaceId ? `?workspaceId=${workspaceId}` : "";
  return withFallback(() => apiClient.get<BillingSummary>(`/api/billing/summary${qs}`), {
    planId: "free",
    planName: "Free",
    status: "free",
    periodStart: null,
    periodEnd: null,
    usage: [{ id: "daily-credits", label: "Daily free credits", used: 0, limit: FREE_DAILY_CREDITS, unit: "credits" }],
    creditPeriod: "daily",
    creditAllowance: FREE_DAILY_CREDITS,
    creditsUsed: 0,
    creditsRemaining: FREE_DAILY_CREDITS,
    dailyCreditAllowance: FREE_DAILY_CREDITS,
    creditsUsedToday: 0,
    creditsRemainingToday: FREE_DAILY_CREDITS,
    dailyUsage: emptyDailyUsage(),
  });
}

export async function createBillingCheckout({
  planId,
  platformCredits,
  workspaceId,
}: {
  planId: BillingPlanId;
  platformCredits: number;
  workspaceId?: string;
}): Promise<string | null> {
  const response = await withFallback(
    () => apiClient.post<{ url?: string | null }>("/api/billing/checkout", { planId, platformCredits, workspaceId }),
    null,
  );
  return response?.url ?? null;
}

export async function cancelScheduledBillingChange(workspaceId?: string): Promise<void> {
  await apiClient.post("/api/billing/scheduled-change/cancel", { workspaceId });
}

export function getBillingHistory(workspaceId?: string, cursor?: string): Promise<BillingHistoryResponse> {
  const params = new URLSearchParams();
  if (workspaceId) params.set("workspaceId", workspaceId);
  if (cursor) params.set("cursor", cursor);
  const query = params.toString();
  return withFallback(
    () => apiClient.get<BillingHistoryResponse>(`/api/billing/history${query ? `?${query}` : ""}`),
    { entries: [], nextCursor: null },
  );
}

export function previewBillingChange({
  planId,
  platformCredits,
  workspaceId,
}: {
  planId: BillingPlanId;
  platformCredits: number;
  workspaceId: string;
}): Promise<BillingChangePreview> {
  return apiClient.post<BillingChangePreview>("/api/billing/preview", { planId, platformCredits, workspaceId });
}
