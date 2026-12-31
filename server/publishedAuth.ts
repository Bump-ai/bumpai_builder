export const PUBLISHED_AUTH_HANDOFF_PARAM = "__bumpai_auth";
export const PUBLISHED_AUTH_HANDOFF_TTL_SECONDS = 120;

export interface PublishedAuthProject {
  publishedUrl?: unknown;
  publishedSubdomain?: unknown;
  customDomain?: unknown;
  [field: string]: unknown;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function hostname(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;

  try {
    return new URL(
      raw.includes("://") ? raw : `https://${raw}`,
    ).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Published auth is a public redirect endpoint, so its destination must belong
 * to the project being authorized. This prevents an attacker from using it as
 * an open redirect or sending a project-scoped handoff token to another host.
 */
export function validatePublishedReturnTo(
  value: unknown,
  project: PublishedAuthProject,
): URL | null {
  const raw = text(value);
  if (!raw || raw.length > 4_096 || /[\r\n\\]/.test(raw)) return null;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }

  if (parsed.username || parsed.password) return null;

  const isDevelopment = process.env.NODE_ENV !== "production";
  const isLocal =
    parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "::1";
  if (
    parsed.protocol !== "https:" &&
    !(isDevelopment && isLocal && parsed.protocol === "http:")
  ) {
    return null;
  }

  const allowedHostnames = new Set<string>();
  const publishedUrlHost = hostname(project.publishedUrl);
  const customDomainHost = hostname(project.customDomain);
  const publishedSubdomain = text(project.publishedSubdomain)?.toLowerCase();
  const publishedRoot =
    hostname(process.env.PREVIEW_DOMAIN) ??
    hostname(process.env.NEXT_PUBLIC_PREVIEW_DOMAIN) ??
    (isDevelopment ? "devsites.example.com" : null);

  if (publishedUrlHost) allowedHostnames.add(publishedUrlHost);
  if (customDomainHost) allowedHostnames.add(customDomainHost);
  if (publishedSubdomain && publishedRoot) {
    allowedHostnames.add(`${publishedSubdomain}.${publishedRoot}`);
  }
  if (isDevelopment && isLocal) {
    allowedHostnames.add(parsed.hostname.toLowerCase());
  }

  return allowedHostnames.has(parsed.hostname.toLowerCase()) ? parsed : null;
}

export function addPublishedAuthHandoff(returnTo: URL, token: string): string {
  const destination = new URL(returnTo);
  destination.searchParams.set(PUBLISHED_AUTH_HANDOFF_PARAM, token);
  return destination.toString();
}
