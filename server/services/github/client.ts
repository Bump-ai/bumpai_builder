import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { EnvelopeEncryptionService, credentialAad, type WrappedDataKey } from '../credentials/EnvelopeEncryptionService.js';
import { assertGitHubSyncLease } from './lease.js';
import { useGitHubBroker } from './broker.js';

export type GitHubKind = 'git' | 'api';
export type GitHubToken = { access_token: string; refresh_token?: string; expires_in?: number; scope?: string; expiresAt?: number };
export class GitHubError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export function githubConfiguration(kind: GitHubKind) {
  const prefix = kind === 'git' ? 'GITHUB_SYNC' : 'GITHUB_API';
  const clientId = process.env[`${prefix}_CLIENT_ID`];
  const clientSecret = process.env[`${prefix}_CLIENT_SECRET`];
  const origin = process.env.GITHUB_INTEGRATION_ORIGIN;
  const slug = process.env.GITHUB_SYNC_APP_SLUG;
  if (!clientId || !clientSecret || !origin ||
    (kind === 'git' && (!slug || !/^[a-z0-9-]+$/.test(slug) || !process.env.GITHUB_SYNC_PRIVATE_KEY))) return null;
  const callback = new URL(`/api/integrations/github/${kind}/callback`, origin).href;
  return { clientId, clientSecret, origin: new URL(origin).origin, callback, slug };
}

export const opaqueState = () => randomBytes(32).toString('base64url');
export const hashState = (state: string) => createHash('sha256').update(state).digest('base64url');

export function webhookSignatureValid(body: Buffer, signature: string | undefined, secret: string | undefined) {
  if (!secret || !signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(body).digest();
  return timingSafeEqual(Buffer.from(signature.slice(7), 'hex'), expected);
}

export async function githubRequest<T>(token: string, path: string, method = 'GET', body?: unknown): Promise<T> {
  await assertGitHubSyncLease();
  if (!path.startsWith('/') || path.startsWith('//')) throw new GitHubError('Choose a GitHub API endpoint.');
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    redirect: 'error',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10', 'User-Agent': 'Bump-AI', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) {
    const status = response.status;
    throw new GitHubError(status === 401 ? 'GitHub authorization expired. Reconnect the account.'
      : status === 403 ? 'GitHub denied this operation. Check the installation or token permissions.'
      : status === 404 ? 'GitHub could not find the requested resource or grant access to it.'
      : status === 422 ? 'GitHub rejected the change. Check the repository name, branch, or protection rules.'
      : 'GitHub is temporarily unavailable.', status);
  }
  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}

export async function exchangeGitHubCode(kind: GitHubKind, input: { code: string; verifier?: string } | { refreshToken: string }): Promise<GitHubToken> {
  const config = githubConfiguration(kind);
  if (!config) throw new GitHubError('GitHub is not configured in this environment.', 503);
  const params = new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret });
  if ('code' in input) {
    params.set('code', input.code);
    params.set('redirect_uri', config.callback);
    if (input.verifier) params.set('code_verifier', input.verifier);
  } else {
    params.set('grant_type', 'refresh_token');
    params.set('refresh_token', input.refreshToken);
  }
  const response = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST', headers: { Accept: 'application/json' }, body: params, redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  const result = await response.json() as GitHubToken;
  if (!response.ok || !result.access_token) throw new GitHubError('GitHub authorization failed. Try connecting again.', 401);
  if (result.expires_in) result.expiresAt = Date.now() + result.expires_in * 1000;
  return result;
}

function aad(account: { _id: unknown; userId: string; kind: string }) {
  return credentialAad({ environment: process.env.BUMPAI_ENVIRONMENT || 'local', userId: account.userId, credentialId: String(account._id), provider: `github-${account.kind}` });
}

export function sealGitHubToken(account: { _id: unknown; userId: string; kind: string }, token: GitHubToken) {
  if (useGitHubBroker()) throw new GitHubError('GitHub user credentials may only be stored inside the credential broker.', 503);
  return new EnvelopeEncryptionService().encrypt(JSON.stringify(token), aad(account));
}

export async function unsealGitHubToken(account: { _id: unknown; userId: string; kind: string; credential?: WrappedDataKey }): Promise<GitHubToken> {
  if (useGitHubBroker()) throw new GitHubError('GitHub user credentials may only be unlocked inside the credential broker.', 503);
  if (!account.credential) throw new GitHubError('Reconnect the GitHub account.', 401);
  return JSON.parse(await new EnvelopeEncryptionService().decrypt(account.credential, aad(account)));
}

export async function githubInstallationToken(installationId: number, repositoryId?: number) {
  const config = githubConfiguration('git');
  const pem = process.env.GITHUB_SYNC_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!config || !pem) throw new GitHubError('GitHub sync is not configured in this environment.', 503);
  const now = Math.floor(Date.now() / 1000);
  const appToken = jwt.sign({ iat: now - 30, exp: now + 540, iss: config.clientId }, pem, { algorithm: 'RS256' });
  return (await githubRequest<{ token: string }>(appToken, `/app/installations/${installationId}/access_tokens`, 'POST',
    repositoryId ? { repository_ids: [repositoryId] } : {})).token;
}

export type GitHubInstallation = { id: number; repository_selection: 'all' | 'selected'; account: { id: number; login: string; avatar_url: string; type: string } };

export async function listGitHubInstallations(token: string) {
  const installations: GitHubInstallation[] = [];
  for (let page = 1; page <= 10; page++) {
    const result = await githubRequest<{ installations: GitHubInstallation[] }>(token, `/user/installations?per_page=100&page=${page}`);
    installations.push(...result.installations);
    if (result.installations.length < 100) break;
  }
  return installations;
}
