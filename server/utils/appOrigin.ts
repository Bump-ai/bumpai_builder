const HTTP_PROTOCOLS = new Set(["http:", "https:"]);

function configuredOrigin(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (!HTTP_PROTOCOLS.has(url.protocol)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Canonical browser origin for links created by the Express API. */
export function getAppOrigin(): string {
  if (process.env.NODE_ENV !== "production") {
    return configuredOrigin(process.env.AUTH0_BASE_URL) ?? "http://localhost:3000";
  }

  const explicitOrigin =
    configuredOrigin(process.env.APP_BASE_URL) ??
    configuredOrigin(process.env.AUTH0_BASE_URL);
  if (explicitOrigin) return explicitOrigin;

  const domain = process.env.DOMAIN_NAME?.trim();
  if (!domain) throw new Error('DOMAIN_NAME or APP_BASE_URL must be configured in production');
  return `https://${domain}`;
}

/** Sender used by project/workspace invitations unless explicitly overridden. */
export function getInviteFromAddress(): string {
  if (process.env.INVITE_FROM_EMAIL?.trim()) {
    return process.env.INVITE_FROM_EMAIL.trim();
  }

  const hostname = new URL(getAppOrigin()).hostname;
  return `Bump AI <noreply@${hostname}>`;
}
