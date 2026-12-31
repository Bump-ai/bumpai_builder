import type {
  AffiliateApplicationInput,
  AffiliateContent,
  SupportFaqItem,
  SupportTicket,
  SupportTicketInput,
  SupportTicketListOptions,
  SupportTicketPage,
  TicketCategory,
  TicketPriority,
  TicketStatus,
} from "@/types";
import { apiClient, isApiEnabled, withFallback } from "./client";

/** Static support answers that remain available without a support backend. */
const SUPPORT_FAQS: SupportFaqItem[] = [
  {
    id: "1",
    question: "How do I create my first app with Bump AI?",
    answer:
      "To create your first app, go to the Dashboard and describe what you want to build. Our AI will generate the code and deploy it for you automatically.",
    category: "Getting Started",
  },
  {
    id: "2",
    question: "What programming languages does Bump AI support?",
    answer:
      "Bump AI currently supports React, Next.js, and Node.js applications. We're constantly adding support for more frameworks and languages.",
    category: "Technical",
  },
  {
    id: "3",
    question: "How much does Bump AI cost?",
    answer:
      "Solo costs $5/month per 100 included credits. Team costs $10/month per 100 shared credits. Check Billing for all credit options and features.",
    category: "Billing",
  },
  {
    id: "5",
    question: "How do I deploy my app?",
    answer:
      "Apps are automatically deployed when you create them. You can also redeploy from the Projects page or through our API.",
    category: "Deployment",
  },
  {
    id: "6",
    question: "Is there a free trial?",
    answer:
      "Yes, we offer a free trial with limited features. You can upgrade to a paid plan anytime to unlock more capabilities.",
    category: "Billing",
  },
];

export function getSupportFaqs(): Promise<SupportFaqItem[]> {
  return withFallback(() => apiClient.get<SupportFaqItem[]>("/api/support/faqs"), SUPPORT_FAQS);
}

interface RawSupportTicket {
  _id?: unknown;
  id?: unknown;
  ticketNumber?: unknown;
  title?: unknown;
  subject?: unknown;
  description?: unknown;
  category?: unknown;
  appLink?: unknown;
  status?: unknown;
  priority?: unknown;
  lastActivityAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

interface TicketEnvelope {
  data?: RawSupportTicket[] | RawSupportTicket;
  pagination?: {
    page?: unknown;
    limit?: unknown;
    total?: unknown;
    totalPages?: unknown;
    hasMore?: unknown;
  };
  summary?: {
    total?: unknown;
    open?: unknown;
    inProgress?: unknown;
    resolved?: unknown;
    urgentActive?: unknown;
  };
}

const ticketStatuses: TicketStatus[] = ["open", "in-progress", "resolved"];
const ticketPriorities: TicketPriority[] = ["low", "medium", "high", "urgent"];
const ticketCategories: TicketCategory[] = [
  "general-question",
  "technical-issue",
  "billing",
  "feature-request",
];

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function normalizeSupportTicket(raw: RawSupportTicket): SupportTicket {
  const subject = stringValue(raw.subject, stringValue(raw.title, "Support request"));
  const status = ticketStatuses.includes(raw.status as TicketStatus)
    ? raw.status as TicketStatus
    : "open";
  const priority = ticketPriorities.includes(raw.priority as TicketPriority)
    ? raw.priority as TicketPriority
    : "medium";
  const category = ticketCategories.includes(raw.category as TicketCategory)
    ? raw.category as TicketCategory
    : "general-question";
  const createdAt = stringValue(raw.createdAt, new Date().toISOString());
  const updatedAt = stringValue(raw.updatedAt, createdAt);

  return {
    id: stringValue(raw.id, stringValue(raw._id)),
    ticketNumber: stringValue(raw.ticketNumber, "Pending"),
    title: subject,
    subject,
    description: stringValue(raw.description),
    category,
    appLink: typeof raw.appLink === "string" && raw.appLink ? raw.appLink : null,
    status,
    priority,
    lastActivityAt: stringValue(raw.lastActivityAt, updatedAt),
    createdAt,
    updatedAt,
  };
}

export async function getSupportTickets(
  options: SupportTicketListOptions = {},
): Promise<SupportTicketPage> {
  const params = new URLSearchParams();
  if (options.page) params.set("page", String(options.page));
  if (options.limit) params.set("limit", String(options.limit));
  if (options.status && options.status !== "all") params.set("status", options.status);
  if (options.search?.trim()) params.set("search", options.search.trim());
  const query = params.size ? `?${params.toString()}` : "";
  const response = await apiClient.get<TicketEnvelope>(`/api/support/tickets${query}`);
  const data = Array.isArray(response.data) ? response.data : [];
  const pagination = response.pagination ?? {};
  const page = typeof pagination.page === "number" ? pagination.page : options.page ?? 1;
  const limit = typeof pagination.limit === "number" ? pagination.limit : options.limit ?? 20;
  const total = typeof pagination.total === "number" ? pagination.total : data.length;

  return {
    tickets: data.map(normalizeSupportTicket),
    page,
    limit,
    total,
    totalPages:
      typeof pagination.totalPages === "number"
        ? pagination.totalPages
        : Math.ceil(total / limit),
    hasMore: pagination.hasMore === true,
  };
}

export async function createSupportTicket(input: SupportTicketInput): Promise<SupportTicket> {
  const response = await apiClient.post<TicketEnvelope>("/api/support/tickets", input);
  if (!response.data || Array.isArray(response.data)) {
    throw new Error("Support ticket response was invalid.");
  }
  return normalizeSupportTicket(response.data);
}

export async function updateSupportTicketStatus(
  ticketId: string,
  status: Extract<TicketStatus, "open" | "resolved">,
): Promise<SupportTicket> {
  const response = await apiClient.patch<TicketEnvelope>(
    `/api/support/tickets/${encodeURIComponent(ticketId)}/status`,
    { status },
  );
  if (!response.data || Array.isArray(response.data)) {
    throw new Error("Support ticket response was invalid.");
  }
  return normalizeSupportTicket(response.data);
}

export function getAffiliateContent(): Promise<AffiliateContent> {
  const fallback: AffiliateContent = {
    hero: { title: "", subtitle: "" },
    stats: [],
    steps: [],
    benefits: [],
    faqs: [],
  };
  return withFallback(() => apiClient.get<AffiliateContent>("/api/affiliates/content"), fallback);
}

/** Submit an affiliate application only when its backend endpoint is available. */
export async function submitAffiliateApplication(input: AffiliateApplicationInput): Promise<boolean> {
  if (!isApiEnabled()) return false;
  await apiClient.post("/api/affiliates/applications", input);
  return true;
}
