import { createHmac, timingSafeEqual } from 'node:crypto';
import { isLocalMode } from '../../local/config.js';
import { appOrigin, SupabaseError } from './policy.js';

/**
 * Supabase Auth "Send Email" hook. Enabling it makes GoTrue post every
 * confirmation, recovery and invitation message to Bump instead of handing it to
 * Supabase's built-in sender, which only reaches organization team members.
 * Bump renders the message and sends it through the platform email provider, so
 * a generated app reaches a real inbox in every deployed environment.
 */
export const SUPABASE_EMAIL_HOOK_PATH = '/api/integrations/supabase/email-hook';

/** Standard Webhooks tolerates modest clock drift; older requests are replays. */
const MAX_SKEW_SECONDS = 300;

export type SupabaseEmailAction =
  | 'signup' | 'invite' | 'recovery' | 'magiclink'
  | 'email_change' | 'email_change_current' | 'email_change_new' | 'reauthentication';

const ACTIONS = new Set<string>([
  'signup', 'invite', 'recovery', 'magiclink',
  'email_change', 'email_change_current', 'email_change_new', 'reauthentication',
]);

/** GoTrue's /verify accepts a narrower set of types than the hook reports. */
const VERIFY_TYPE: Partial<Record<SupabaseEmailAction, string>> = {
  signup: 'signup', invite: 'invite', recovery: 'recovery', magiclink: 'magiclink',
  email_change: 'email_change', email_change_current: 'email_change', email_change_new: 'email_change',
};

export interface SupabaseEmailRequest {
  email: string;
  action: SupabaseEmailAction;
  token: string;
  tokenHash: string;
  redirectTo: string;
}

export interface SendEmailHookHeaders {
  id: string;
  timestamp: string;
  signature: string;
}

function projectHookId(projectId: string): string {
  if (typeof projectId !== 'string' || !/^[a-f0-9]{24}$/.test(projectId)) {
    throw new SupabaseError('Invalid project for email delivery.', 'SUPABASE_INVALID_REQUEST', 400);
  }
  return projectId;
}

/**
 * The broker has no browser-origin configuration, so both services resolve the
 * same canonical origin here instead of from deployment-specific variables.
 */
export function platformOrigin(): string {
  if (isLocalMode()) return appOrigin();
  return (process.env.BUMPAI_ENVIRONMENT || 'dev') === 'prod' ? 'https://builder.example.com' : 'https://devbuilder.example.com';
}

/** One Bump project owns one Supabase binding, so its id addresses the hook. */
export function sendEmailHookUri(projectId: string): string {
  return `${platformOrigin()}${SUPABASE_EMAIL_HOOK_PATH}/${projectHookId(projectId)}`;
}

/**
 * Main verifies these signatures and the broker writes them into Supabase, so
 * both derive the per-project secret from the secret they already share. The
 * distinct label keeps this separate from internal request signing, and a
 * project owner who reads the value back cannot recover the platform secret.
 */
export function sendEmailHookSecret(projectId: string): string {
  return `v1,whsec_${hookKey(projectId).toString('base64')}`;
}

function hookKey(projectId: string): Buffer {
  const platform = process.env.CREDENTIAL_BROKER_INTERNAL_SECRET?.trim();
  if (!platform || platform.length < 32) {
    throw new SupabaseError('Platform email delivery is not configured.', 'SUPABASE_EMAIL_HOOK_UNCONFIGURED', 503);
  }
  return createHmac('sha256', platform).update(`supabase-send-email-hook:v1:${projectHookId(projectId)}`).digest();
}

/** Standard Webhooks: HMAC-SHA256 over `id.timestamp.body` with the raw secret. */
export function verifySendEmailSignature(projectId: string, headers: SendEmailHookHeaders, body: Buffer, now = Date.now()): boolean {
  const seconds = Number(headers.timestamp);
  if (!headers.timestamp.trim() || !Number.isFinite(seconds) || Math.abs(now / 1000 - seconds) > MAX_SKEW_SECONDS) return false;
  if (!headers.id || headers.id.length > 256 || !/^[\x20-\x7e]+$/.test(headers.id)) return false;
  const expected = createHmac('sha256', hookKey(projectId))
    .update(`${headers.id}.${headers.timestamp}.${body.toString('utf8')}`).digest();
  // A single header may carry several space-separated versioned signatures.
  return headers.signature.split(' ').some((candidate) => {
    const [version, value] = candidate.split(',');
    if (version !== 'v1' || !value) return false;
    const actual = Buffer.from(value, 'base64');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}

function hookRecipient(value: unknown): string {
  if (typeof value !== 'string' || value.length > 254 || !/^[^\s@,;<>]+@[^\s@.,;<>]+(\.[^\s@.,;<>]+)+$/.test(value)) {
    throw new SupabaseError('The email hook payload has no usable recipient.', 'SUPABASE_EMAIL_HOOK_INVALID', 400);
  }
  return value;
}

/** GoTrue already checked this against the project allowlist; recheck the shape. */
function safeRedirect(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 2048) return '';
  try {
    const url = new URL(value);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.bump.localhost');
    if (url.username || url.password) return '';
    if (url.protocol !== 'https:' && !(isLocalMode() && url.protocol === 'http:' && loopback)) return '';
    return url.toString();
  } catch { return ''; }
}

export function parseSendEmailPayload(body: Buffer): SupabaseEmailRequest {
  let payload: any;
  try { payload = JSON.parse(body.toString('utf8')); }
  catch { throw new SupabaseError('The email hook payload is not valid JSON.', 'SUPABASE_EMAIL_HOOK_INVALID', 400); }
  const data = payload?.email_data;
  const action = data?.email_action_type;
  if (!data || typeof action !== 'string' || !ACTIONS.has(action)) {
    throw new SupabaseError('The email hook payload has no supported action.', 'SUPABASE_EMAIL_HOOK_INVALID', 400);
  }
  // Reauthentication carries a code and no link; every other action has both.
  const token = typeof data.token === 'string' ? data.token : '';
  const tokenHash = typeof data.token_hash === 'string' ? data.token_hash : '';
  if (!/^[A-Za-z0-9]{0,32}$/.test(token) || !/^[A-Za-z0-9_-]{0,256}$/.test(tokenHash) || (!token && !tokenHash)) {
    throw new SupabaseError('The email hook payload has no usable verification token.', 'SUPABASE_EMAIL_HOOK_INVALID', 400);
  }
  return {
    email: hookRecipient(payload?.user?.email),
    action: action as SupabaseEmailAction,
    token,
    tokenHash,
    redirectTo: safeRedirect(data.redirect_to),
  };
}

/**
 * Rebuild the link GoTrue's default template would have produced. The project
 * URL comes from Bump's stored binding rather than the payload, and the PKCE
 * `code` exchange the generated client expects is unchanged by this hook.
 */
export function verificationLink(projectUrl: string, request: SupabaseEmailRequest): string | null {
  const type = VERIFY_TYPE[request.action];
  if (!type || !request.tokenHash) return null;
  const url = new URL('/auth/v1/verify', projectUrl);
  url.searchParams.set('token', request.tokenHash);
  url.searchParams.set('type', type);
  if (request.redirectTo) url.searchParams.set('redirect_to', request.redirectTo);
  return url.toString();
}
