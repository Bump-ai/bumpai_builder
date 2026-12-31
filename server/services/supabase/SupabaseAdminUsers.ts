import { SupabaseError } from './policy.js';

export interface AppUser {
  id: string;
  email: string | null;
  createdAt: string | null;
  lastSignInAt: string | null;
  emailConfirmedAt: string | null;
  bannedUntil: string | null;
}

export interface AuthAdminConnection { url: string; key: string }

export function appUserId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)) {
    throw new SupabaseError('Choose a valid app user.', 'SUPABASE_INVALID_USER', 400);
  }
  return value;
}

export function invitationEmail(value: unknown): string {
  if (typeof value !== 'string' || value.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value.trim())) {
    throw new SupabaseError('Enter a valid email address.', 'SUPABASE_INVALID_EMAIL', 400);
  }
  return value.trim();
}

/** This selector is used only inside the broker; generated apps use policy.ts. */
export function selectAuthAdminKey(keys: unknown): string {
  if (Array.isArray(keys)) {
    const modern = keys.find(key => key?.type === 'secret' && typeof key.api_key === 'string' && /^sb_secret_[A-Za-z0-9_-]{16,}$/.test(key.api_key));
    if (modern) return modern.api_key;
    for (const key of keys) {
      if (key?.name !== 'service_role' || typeof key.api_key !== 'string' || key.api_key.length > 8192) continue;
      try {
        const parts = key.api_key.split('.');
        if (parts.length === 3 && JSON.parse(Buffer.from(parts[1], 'base64url').toString()).role === 'service_role') return key.api_key;
      } catch { /* Never fall back to a public/invalid key. */ }
    }
  }
  throw new SupabaseError('Supabase user management needs an active secret API key. Check API keys in Supabase, then try again.', 'SUPABASE_ADMIN_KEY_REQUIRED', 409);
}

export function publicAppUser(value: any): AppUser {
  const date = (input: unknown) => typeof input === 'string' && Number.isFinite(Date.parse(input)) ? input : null;
  return {
    id: appUserId(value?.id),
    email: typeof value.email === 'string' ? value.email : null,
    createdAt: date(value.created_at), lastSignInAt: date(value.last_sign_in_at),
    emailConfirmedAt: date(value.email_confirmed_at), bannedUntil: date(value.banned_until),
  };
}

async function adminRequest(connection: AuthAdminConnection, path: string, method = 'GET', body?: unknown) {
  const response = await fetch(`${connection.url}/auth/v1${path}`, {
    method, redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: { apikey: connection.key, Authorization: `Bearer ${connection.key}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    if (response.status === 429) throw new SupabaseError('Supabase is limiting requests. Try again shortly.', 'SUPABASE_RATE_LIMITED', 429);
    if ([400, 422].includes(response.status)) throw new SupabaseError('Supabase could not complete this action. The account may already exist, or email delivery may need setup.', 'SUPABASE_USER_ACTION_FAILED', 409);
    if ([401, 403].includes(response.status)) throw new SupabaseError('User management access could not be verified. Reconnect Supabase and check the project API keys.', 'SUPABASE_USER_ACCESS_REQUIRED', 403);
    if (response.status === 404) throw new SupabaseError('This app user no longer exists. Refresh the user list.', 'SUPABASE_USER_NOT_FOUND', 404);
    throw new SupabaseError('Supabase user management is temporarily unavailable.');
  }
  return response.json();
}

export async function listAppUsers(connection: AuthAdminConnection, page: unknown) {
  if (!Number.isInteger(page) || Number(page) < 1 || Number(page) > 10_000) throw new SupabaseError('Choose a valid user page.', 'SUPABASE_INVALID_PAGE', 400);
  const perPage = 25;
  const result = await adminRequest(connection, `/admin/users?page=${page}&per_page=${perPage}`);
  if (!Array.isArray(result.users)) throw new SupabaseError('Supabase returned an invalid user list.');
  return { users: result.users.slice(0, perPage).map(publicAppUser), page: Number(page), hasMore: result.users.length >= perPage };
}

export async function inviteAppUser(connection: AuthAdminConnection, email: string, redirectUrl: string) {
  const result = await adminRequest(connection, `/invite?redirect_to=${encodeURIComponent(redirectUrl)}`, 'POST', { email: invitationEmail(email) });
  return { user: publicAppUser(result.user || result) };
}

export async function setAppUserAccess(connection: AuthAdminConnection, userId: unknown, suspended: unknown) {
  if (typeof suspended !== 'boolean') throw new SupabaseError('Choose a valid access setting.', 'SUPABASE_INVALID_SETTINGS', 400);
  const result = await adminRequest(connection, `/admin/users/${appUserId(userId)}`, 'PUT', { ban_duration: suspended ? '876000h' : 'none' });
  return { user: publicAppUser(result.user || result) };
}
