import { AsyncLocalStorage } from 'node:async_hooks';
import { signInternalRequest } from '../credentials/InternalRequestAuth.js';
import { GitHubError } from './client.js';

const execution = new AsyncLocalStorage<boolean>();
export const withGitHubBroker = <T>(run: () => Promise<T>) => execution.run(true, run);
export const useGitHubBroker = () => process.env.CREDENTIAL_BROKER_ENABLED === 'true' && execution.getStore() !== true;

export async function githubBroker<T = any>(operation: string, input: Record<string, unknown>): Promise<T> {
  const base = process.env.CREDENTIAL_BROKER_INTERNAL_URL?.replace(/\/$/, '');
  if (!base) throw new GitHubError('The connector credential service is unavailable.', 503);
  const path = `/internal/github/${operation}`;
  const body = Buffer.from(JSON.stringify(input));
  const response = await fetch(base + path, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000), body,
    headers: { 'Content-Type': 'application/json', ...signInternalRequest({ method: 'POST', path, body }) } });
  const data = await response.json();
  if (!response.ok) throw new GitHubError(data.error || 'The GitHub connector request failed.', response.status);
  return data as T;
}
