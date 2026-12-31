import { isLocalMode } from '../../local/config.js';

export class SupabaseError extends Error {
  constructor(message: string, public code = 'SUPABASE_UNAVAILABLE', public statusCode = 503) {
    super(message);
  }
}

export function projectRef(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z]{20}$/.test(value)) {
    throw new SupabaseError('Choose a valid Supabase project.', 'SUPABASE_INVALID_PROJECT', 400);
  }
  return value;
}

/** Browser configuration is deliberately limited to public application keys. */
export function isPublicSupabaseKey(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  if (/^sb_publishable_[A-Za-z0-9_-]{16,}$/.test(value)) return true;
  try {
    const parts = value.split('.');
    return parts.length === 3 && JSON.parse(Buffer.from(parts[1], 'base64url').toString()).role === 'anon';
  } catch { return false; }
}

export function selectPublicSupabaseKey(keys: unknown): string {
  if (!Array.isArray(keys)) throw new SupabaseError('Supabase did not return application keys.');
  const publishable = keys.find(key => key?.type === 'publishable' && typeof key.api_key === 'string' && key.api_key.startsWith('sb_publishable_') && isPublicSupabaseKey(key.api_key));
  const legacy = keys.find(key => key?.name === 'anon' && key.type !== 'secret' && isPublicSupabaseKey(key.api_key));
  const key = publishable?.api_key || legacy?.api_key;
  if (!key) throw new SupabaseError('Create a publishable API key in Supabase, then reconnect this project.', 'SUPABASE_PUBLIC_KEY_REQUIRED', 409);
  return key;
}

/** `managedHookUri` identifies Bump's own Send Email hook for this app. */
export function publicAuthSettings(config: Record<string, unknown>, managedHookUri?: string) {
  return {
    emailEnabled: config.external_email_enabled === true,
    signupEnabled: config.disable_signup !== true,
    emailConfirmationRequired: config.mailer_autoconfirm !== true,
    emailDeliveryConfigured: Boolean(config.smtp_host && config.smtp_admin_email) || config.hook_send_email_enabled === true,
    emailDeliveryManaged: Boolean(managedHookUri) && config.hook_send_email_enabled === true && config.hook_send_email_uri === managedHookUri,
    redirectUrls: typeof config.uri_allow_list === 'string' ? config.uri_allow_list.split(',').map(value => value.trim()).filter(Boolean) : [],
  };
}

/** Preserve all provider settings and existing redirect entries. */
export function mergeAuthRedirects(current: unknown, urls: string[]): string {
  const existing = typeof current === 'string' ? current.split(',').map(value => value.trim()).filter(Boolean) : [];
  for (const value of urls) {
    const url = new URL(value);
    const local = isLocalMode() && url.protocol === 'http:' && (url.hostname.endsWith('.bump.localhost') || url.hostname === '127.0.0.1');
    if ((!local && url.protocol !== 'https:') || !/^[a-z0-9.-]+$/i.test(url.hostname) || url.hostname.includes('..') || url.username || url.password || url.hash || url.pathname !== '/' ||
        url.searchParams.size !== 1 || !['callback', 'recovery', 'invite'].includes(url.searchParams.get('bump_auth') || '') || [...url.searchParams.keys()].some(key => key !== 'bump_auth')) {
      throw new SupabaseError('Invalid authentication callback URL.', 'SUPABASE_INVALID_REDIRECT', 400);
    }
  }
  return [...new Set([...existing, ...urls])].join(',');
}

export function appOrigin(): string {
  const raw = isLocalMode() ? process.env.BUMP_LOCAL_APP_ORIGIN : process.env.AUTH0_BASE_URL || process.env.APP_BASE_URL || (process.env.DOMAIN_NAME ? `https://${process.env.DOMAIN_NAME}` : '');
  const url = new URL(raw || 'https://invalid.invalid');
  if (url.hostname === 'invalid.invalid' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || (!isLocalMode() && url.protocol !== 'https:')) {
    throw new SupabaseError('The Bump application origin is not configured.');
  }
  return url.origin;
}

export function oauthCallbackUrl(): string {
  const url = new URL(`${appOrigin()}/api/integrations/supabase/callback`);
  // Supabase permits HTTP callbacks only for exact localhost. The relay returns
  // to the canonical app origin so the host-only OAuth cookie is still checked.
  if (isLocalMode()) {
    url.protocol = 'http:';
    url.hostname = 'localhost';
    url.pathname += '/local';
  }
  return url.toString();
}
