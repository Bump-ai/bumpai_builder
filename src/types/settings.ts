/** Settings-surface types (docs: billing.md, project-settings.md). */

export interface UsageMetric {
  id: string;
  label: string;
  used: number;
  limit: number | null; // null = unlimited
  unit?: string;
}

export type BillingPlanId = "free" | "solo" | "team";

export interface DailyCreditUsage {
  /** Calendar date in YYYY-MM-DD format. */
  date: string;
  credits: number;
}

export interface CreditBucket {
  source: "daily" | "monthly" | "addon" | "topup" | "bonus" | "promotion" | "refund" | "upgrade_delta";
  remaining: number;
  expiresAt: string | null;
}

export interface PendingBillingChange {
  planId: BillingPlanId;
  creditAllowance: number;
  effectiveAt: string;
  kind: "activation" | "upgrade" | "downgrade" | "cancellation";
}

export interface BillingChangePreview {
  changeType: "activation" | "upgrade" | "downgrade";
  effective: "immediately_after_payment" | "period_end";
  chargeTodayEstimateUsd: number;
  creditsAdded: number;
  newBalance: number;
  nextRenewalAt: string | null;
  teamFeaturesActivate: boolean;
  note: string;
}

export interface BillingSummary {
  planId?: BillingPlanId | null;
  planName: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  usage: UsageMetric[];
  creditPeriod?: "daily" | "monthly";
  creditAllowance?: number | null;
  promotionalCreditAllowance?: number | null;
  creditsUsed?: number | null;
  creditsRemaining?: number | null;
  /** Backward-compatible Free-plan fields. Prefer the generic credit fields above. */
  dailyCreditAllowance?: number | null;
  creditsUsedToday?: number | null;
  creditsRemainingToday?: number | null;
  dailyUsage?: DailyCreditUsage[];
  /** Subscription lifecycle status returned by the billing API. */
  status?: "free" | "trialing" | "active" | "past_due" | "canceled" | "incomplete" | null;
  creditsReserved?: number | null;
  pendingChange?: PendingBillingChange | null;
  creditBuckets?: CreditBucket[];
}

export interface BillingHistoryEntry {
  id: string;
  stripeInvoiceId?: string | null;
  planId: BillingPlanId;
  planName: string;
  creditAllowance: number;
  creditsGranted?: number | null;
  amountPaidMinor: number;
  currency: string;
  status: "paid" | "open" | "failed" | "void" | "refunded";
  purchasedAt: string;
  periodStart?: string | null;
  periodEnd?: string | null;
  invoiceUrl?: string | null;
}

export interface BillingHistoryResponse {
  entries: BillingHistoryEntry[];
  nextCursor: string | null;
}

export interface ProjectSettings {
  id: string;
  name: string;
  description: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  ownerName: string | null;
  ownerEmail: string | null;
  createdByName: string | null;
  workspaceName: string | null;
  workspaceId: string | null;
  apiCost: number | null;
  creditsConsumed: number | null;
  isPublished: boolean;
  publishedUrl: string | null;
  isOwner: boolean;
}
