/** Static support FAQ content displayed by the Support Center. */
export interface SupportFaqItem {
  id: string;
  question: string;
  answer: string;
  category: string;
}

export type TicketStatus = "open" | "in-progress" | "resolved";
export type TicketPriority = "low" | "medium" | "high" | "urgent";
export type TicketCategory =
  | "general-question"
  | "technical-issue"
  | "billing"
  | "feature-request";

export const SUPPORT_TICKET_CATEGORY_OPTIONS: ReadonlyArray<{
  value: TicketCategory;
  label: string;
}> = [
  { value: "general-question", label: "General Question" },
  { value: "technical-issue", label: "Technical Issue" },
  { value: "billing", label: "Billing" },
  { value: "feature-request", label: "Feature Request" },
];

export interface SupportTicket {
  id: string;
  ticketNumber: string;
  title: string;
  subject: string;
  description: string;
  category: TicketCategory;
  appLink: string | null;
  status: TicketStatus;
  priority: TicketPriority;
  lastActivityAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SupportTicketInput {
  subject: string;
  appLink?: string;
  description: string;
  category: TicketCategory;
  clientRequestId?: string;
}

export interface SupportTicketListOptions {
  page?: number;
  limit?: number;
  status?: "all" | TicketStatus;
  search?: string;
}

export interface SupportTicketPage {
  tickets: SupportTicket[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
}

/** Affiliate program (docs/pages/web-app/affiliates.md) — content-owned. */
export interface AffiliateStat {
  label: string;
  value: string;
}
export interface AffiliateStep {
  title: string;
  description: string;
}
export interface AffiliateBenefit {
  title: string;
  subtitle: string;
  description: string;
}
export interface AffiliateFaq {
  question: string;
  answer: string;
}
export interface AffiliateContent {
  hero: { title: string; subtitle: string };
  stats: AffiliateStat[];
  steps: AffiliateStep[];
  benefits: AffiliateBenefit[];
  faqs: AffiliateFaq[];
}
export interface AffiliateApplicationInput {
  websiteUrl: string;
  socialMediaUrl?: string;
  shortBio: string;
}
