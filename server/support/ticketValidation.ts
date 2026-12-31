export const SUPPORT_TICKET_CATEGORIES = [
  "general-question",
  "technical-issue",
  "billing",
  "feature-request",
] as const;

export const SUPPORT_TICKET_STATUSES = ["open", "in-progress", "resolved"] as const;
export const SUPPORT_TICKET_PRIORITIES = ["low", "medium", "high", "urgent"] as const;

export type SupportTicketCategory = (typeof SUPPORT_TICKET_CATEGORIES)[number];
export type SupportTicketStatus = (typeof SUPPORT_TICKET_STATUSES)[number];
export type SupportTicketPriority = (typeof SUPPORT_TICKET_PRIORITIES)[number];

export interface CreateSupportTicketData {
  subject: string;
  description: string;
  category: SupportTicketCategory;
  appLink?: string;
  clientRequestId?: string;
}

export interface SupportTicketListQuery {
  page: number;
  limit: number;
  status?: SupportTicketStatus;
  search?: string;
}

type ValidationSuccess<T> = { ok: true; value: T };
type ValidationFailure = { ok: false; errors: Record<string, string> };
export type ValidationResult<T> = ValidationSuccess<T> | ValidationFailure;

function compactSingleLine(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function normalizedDescription(value: string): string {
  return value.replace(/\r\n?/g, "\n").trim();
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function queryString(
  value: unknown,
  field: string,
  errors: Record<string, string>,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    errors[field] = `${field[0]?.toUpperCase()}${field.slice(1)} must be a single value.`;
    return undefined;
  }
  return value.trim() || undefined;
}

function positiveInteger(
  value: unknown,
  fallback: number,
  field: "page" | "limit",
  errors: Record<string, string>,
): number {
  if (value === undefined) return fallback;
  const isIntegerNumber = typeof value === "number" && Number.isInteger(value) && value > 0;
  const isIntegerString = typeof value === "string" && /^[1-9]\d*$/.test(value.trim());
  if (!isIntegerNumber && !isIntegerString) {
    errors[field] = `${field === "page" ? "Page" : "Limit"} must be a positive integer.`;
    return fallback;
  }
  return Number(value);
}

export function parseCreateSupportTicket(input: unknown): ValidationResult<CreateSupportTicketData> {
  const source = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const errors: Record<string, string> = {};

  const subject = typeof source.subject === "string" ? compactSingleLine(source.subject) : "";
  if (subject.length < 3) errors.subject = "Subject must be at least 3 characters.";
  else if (subject.length > 160) errors.subject = "Subject must be 160 characters or fewer.";

  const description =
    typeof source.description === "string" ? normalizedDescription(source.description) : "";
  if (description.length < 10) errors.description = "Description must be at least 10 characters.";
  else if (description.length > 10_000) {
    errors.description = "Description must be 10,000 characters or fewer.";
  }

  const category = optionalString(source.category);
  if (!category || !SUPPORT_TICKET_CATEGORIES.includes(category as SupportTicketCategory)) {
    errors.category = "Select a valid support category.";
  }

  let appLink = optionalString(source.appLink);
  if (appLink) {
    if (appLink.length > 2_048) {
      errors.appLink = "App link must be 2,048 characters or fewer.";
    } else {
      try {
        const url = new URL(appLink);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
          errors.appLink = "App link must be a valid HTTP or HTTPS URL.";
        } else {
          appLink = url.toString();
        }
      } catch {
        errors.appLink = "App link must be a valid HTTP or HTTPS URL.";
      }
    }
  }

  const clientRequestId = optionalString(source.clientRequestId);
  if (
    clientRequestId &&
    (clientRequestId.length > 100 || !/^[a-zA-Z0-9_-]+$/.test(clientRequestId))
  ) {
    errors.clientRequestId = "Submission identifier is invalid.";
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      subject,
      description,
      category: category as SupportTicketCategory,
      ...(appLink ? { appLink } : {}),
      ...(clientRequestId ? { clientRequestId } : {}),
    },
  };
}

export function parseSupportTicketListQuery(
  input: Record<string, unknown>,
): ValidationResult<SupportTicketListQuery> {
  const errors: Record<string, string> = {};
  const page = positiveInteger(input.page, 1, "page", errors);
  const limit = Math.min(50, positiveInteger(input.limit, 20, "limit", errors));
  const rawStatus = queryString(input.status, "status", errors);
  const status =
    rawStatus && rawStatus !== "all" ? rawStatus as SupportTicketStatus : undefined;
  if (status && !SUPPORT_TICKET_STATUSES.includes(status)) {
    errors.status = "Select a valid ticket status.";
  }

  const search = queryString(input.search, "search", errors);
  if (search && search.length > 100) errors.search = "Search must be 100 characters or fewer.";
  if (page > 100_000) errors.page = "Page number is too large.";

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      page,
      limit,
      ...(status ? { status } : {}),
      ...(search ? { search: compactSingleLine(search) } : {}),
    },
  };
}

export function parseUserTicketStatus(input: unknown): ValidationResult<SupportTicketStatus> {
  const source = input && typeof input === "object" ? input as Record<string, unknown> : {};
  if (source.status !== "open" && source.status !== "resolved") {
    return {
      ok: false,
      errors: { status: "Users can only reopen or resolve their own tickets." },
    };
  }
  return { ok: true, value: source.status };
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
