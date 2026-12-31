import { signInternalRequest } from '../credentials/InternalRequestAuth.js';
import { SupabaseError } from './policy.js';

export async function supabaseBroker<T = any>(operation: string, input: Record<string, unknown>): Promise<T> {
  const base = process.env.CREDENTIAL_BROKER_INTERNAL_URL?.replace(/\/$/, '');
  if (!base || process.env.CREDENTIAL_BROKER_ENABLED !== 'true') throw new SupabaseError('Supabase connections require the credential service.');
  const path = `/internal/supabase/${operation}`;
  const body = Buffer.from(JSON.stringify(input));
  const response = await fetch(`${base}${path}`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(operation === 'auth-settings' ? 180_000 : 60_000),
    headers: { 'Content-Type': 'application/json', ...signInternalRequest({ method: 'POST', path, body }) }, body });
  const data = await response.json();
  if (!response.ok) throw new SupabaseError(data.error || 'Supabase request failed.', data.code, response.status);
  return data as T;
}
