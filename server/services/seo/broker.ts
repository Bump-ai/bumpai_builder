import { AsyncLocalStorage } from 'node:async_hooks';
import { signInternalRequest } from '../credentials/InternalRequestAuth.js';
import { AppDatabaseError } from '../app-database/config.js';

const execution = new AsyncLocalStorage<boolean>();
export const inSearchConsoleBroker = () => execution.getStore() === true;
export const withSearchConsoleBroker = <T>(run: () => Promise<T>) => execution.run(true, run);
export const useSearchConsoleBroker = () => process.env.CREDENTIAL_BROKER_ENABLED === 'true' && !inSearchConsoleBroker();

export async function searchConsoleBroker<T = any>(operation: string, input: Record<string, unknown>): Promise<T> {
  const base = process.env.CREDENTIAL_BROKER_INTERNAL_URL?.replace(/\/$/, '');
  if (!base) throw new AppDatabaseError('The connector credential service is unavailable.', 'CONNECTOR_BROKER_UNAVAILABLE', 503);
  const path = `/internal/search-console/${operation}`;
  const body = Buffer.from(JSON.stringify(input));
  const response = await fetch(base + path, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000), body,
    headers: { 'Content-Type': 'application/json', ...signInternalRequest({ method: 'POST', path, body }) },
  });
  const data = await response.json();
  if (!response.ok) throw new AppDatabaseError(data.error || 'The connector request failed.', data.code || 'CONNECTOR_BROKER_ERROR', response.status);
  return data as T;
}
