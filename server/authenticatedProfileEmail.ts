import { normalizeAuth0Issuer } from './auth0Config.js';

export class ProfileIdentityUnavailableError extends Error {
  constructor() {
    super('Unable to verify profile identity. Please retry.');
    this.name = 'ProfileIdentityUnavailableError';
  }
}

/** Resolve identity only after JWT issuer, audience and signature validation. */
export async function authenticatedProfileIdentity(
  subject: string,
  tokenEmail: unknown,
  authorization: unknown,
  options: { issuer?: string; fetch?: typeof fetch; tokenEmailVerified?: unknown } = {},
): Promise<{ email: string; verified: boolean }> {
  const normalizeEmail = (value: unknown): string => {
    if (typeof value !== 'string') return '';
    const email = value.trim().toLowerCase();
    return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
  };

  if (tokenEmail) {
    const email = normalizeEmail(tokenEmail);
    if (!email) throw new ProfileIdentityUnavailableError();
    return { email, verified: options.tokenEmailVerified === true };
  }

  // API access tokens normally contain sub, but not the OIDC email claim.
  // Request-body email is deliberately never accepted as identity evidence.
  const issuer = normalizeAuth0Issuer(options.issuer);
  if (!subject || !issuer.startsWith('https://') || typeof authorization !== 'string' ||
      !/^Bearer [^\s]+$/.test(authorization)) {
    throw new ProfileIdentityUnavailableError();
  }
  try {
    const response = await (options.fetch ?? fetch)(new URL('userinfo', issuer), {
      headers: { Authorization: authorization, Accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
      redirect: 'error',
      cache: 'no-store',
    });
    if (!response.ok) throw new ProfileIdentityUnavailableError();
    const identity = await response.json() as Record<string, unknown>;
    if (identity.sub !== subject) throw new ProfileIdentityUnavailableError();
    // Identities without an email can retain the existing placeholder behavior.
    if (identity.email === undefined || identity.email === null) return { email: '', verified: false };
    const email = normalizeEmail(identity.email);
    if (!email) throw new ProfileIdentityUnavailableError();
    return { email, verified: identity.email_verified === true };
  } catch {
    // Never log bearer credentials, upstream bodies, or create a placeholder
    // merely because the identity provider is temporarily unavailable.
    throw new ProfileIdentityUnavailableError();
  }
}
