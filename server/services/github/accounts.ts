import { requireProjectOwnerAudience, validateAudience } from '../connectionSharing.js';
import { createUnderPolicy, requireCreation } from '../connectorAdministration.js';
import mongoose, { type ClientSession } from 'mongoose';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';
import { GitHubAccount, GitHubApiLink, GitHubOAuthState, GitHubRepository } from '../../models/GitHub.mongoose.js';
import type { IProjectMetadata } from '../../models/ProjectMetadata.mongoose.js';
import { exchangeGitHubCode, githubConfiguration, hashState, listGitHubInstallations, githubRequest, GitHubError, sealGitHubToken, unsealGitHubToken, type GitHubKind, type GitHubToken } from './client.js';
import { githubBroker, useGitHubBroker } from './broker.js';

export const githubScopes = ['read:user', 'repo', 'public_repo', 'workflow', 'gist', 'notifications', 'user:email', 'read:org', 'project'] as const;
export const githubObjectId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);

export async function requireGitHubWorkspace(workspaceId: unknown, userId: string, admin = false) {
  if (!githubObjectId(workspaceId)) throw new GitHubError('Choose a workspace.');
  const member = await WorkspaceMember.findOne({ workspaceId, userId }).select('role').lean();
  if (!member || member.role === 'viewer' || (admin && !['owner', 'admin'].includes(member.role))) {
    throw new GitHubError('You don’t have permission to manage GitHub for this workspace.', 403);
  }
  return workspaceId;
}

export function visibleGitHubAccounts(userId: string) {
  return { $or: [{ userId }, { shareWorkspace: true }, { sharedWith: userId }] };
}

export async function setGitHubApiLink(project: IProjectMetadata, userId: string, id: unknown, session?: ClientSession, activeOnly = false) {
  const workspaceId = await requireGitHubWorkspace(String(project.workspaceId), userId);
  if (!githubObjectId(id)) throw new GitHubError('Choose a GitHub API connection.', 404);
  const account = await GitHubAccount.findOne({ _id: id, workspaceId, ...visibleGitHubAccounts(userId), kind: 'api',
    ...(activeOnly ? { enabled: { $ne: false }, needsReconnect: { $ne: true } } : {}) }).session(session ?? null).lean();
  if (!account) throw new GitHubError('Choose a GitHub API connection you can access.', 404);
  await requireProjectOwnerAudience(workspaceId, project.userId, account.userId, account, session);
  await GitHubApiLink.updateOne({ projectId: String(project._id) }, { $set: { workspaceId, accountId: id } }, { upsert: true, session });
}

export async function saveGitHubAccount(input: { workspaceId: string; userId: string; kind: GitHubKind; token: GitHubToken; method: 'oauth' | 'token'; label?: string; accountId?: string; sharing?: unknown; sharedWith?: unknown }) {
  if (useGitHubBroker()) return githubBroker<string>('save-account', input);
  const { workspaceId, userId, kind, token, method, label, accountId } = input;
  if (kind === 'api' && !accountId) await requireCreation(workspaceId, userId, 'github');
  const audience = kind === 'api' && !accountId ? await validateAudience(workspaceId, userId, input.sharing, input.sharedWith) : {};
  const identity = await githubRequest<{ id: number; login: string }>(token.access_token, '/user');
  if (accountId && (!githubObjectId(accountId) || !await GitHubAccount.exists({ _id: accountId, workspaceId, userId, kind, githubId: identity.id }))) {
    throw new GitHubError('Reconnect with the same GitHub account, or create a separate connection.', 409);
  }
  const existing = kind === 'git' ? await GitHubAccount.findOne({ workspaceId, userId, kind, githubId: identity.id }).select('_id').lean() : null;
  const id = accountId || existing?._id || new mongoose.Types.ObjectId();
  const credential = await sealGitHubToken({ _id: id, userId, kind }, token);
  const save = async (session?: ClientSession) => GitHubAccount.findOneAndUpdate({ _id: id, workspaceId, userId, kind, githubId: identity.id }, {
    $setOnInsert: { label: label || identity.login, ...audience },
    $set: { login: identity.login, needsReconnect: false, credential, method, scopes: (token.scope ?? '').split(/[ ,]+/).filter(Boolean) },
  }, { upsert: !accountId, returnDocument: 'after', session }).lean();
  const account = kind === 'api' && !accountId ? await createUnderPolicy(workspaceId, userId, 'github', save) : await save();
  if (!account) throw new GitHubError('This GitHub connection no longer exists.', 404);
  if (label) await GitHubAccount.updateOne({ _id: account!._id }, { $set: { label } });
  return String(account!._id);
}

export async function accountToken(id: string, workspaceId: string, userId: string, kind: GitHubKind) {
  if (useGitHubBroker()) throw new GitHubError('GitHub user credentials may only be unlocked inside the credential broker.', 503);
  if (!githubObjectId(id)) throw new GitHubError('Choose a GitHub connection.');
  const account = await GitHubAccount.findOne({ _id: id, workspaceId, userId, kind }).select('+credential').lean();
  if (!account) throw new GitHubError('This GitHub connection is unavailable.', 404);
  let token = await unsealGitHubToken(account);
  if (token.expiresAt && token.expiresAt < Date.now() + 60_000) {
    if (!token.refresh_token) throw new GitHubError('Reconnect the GitHub account.', 401);
    token = await exchangeGitHubCode(kind, { refreshToken: token.refresh_token });
    const credential = await sealGitHubToken(account, token);
    await GitHubAccount.updateOne({ _id: account._id }, { $set: { credential } });
  }
  return { account, token: token.access_token };
}

export async function completeGitHubOAuth(kind: GitHubKind, state: string, code: unknown): Promise<string> {
  if (useGitHubBroker()) return githubBroker<string>('complete', { kind, state, code });
  const config = githubConfiguration(kind);
  if (!config || !/^[\w-]{43}$/.test(state)) throw new GitHubError('Restart GitHub connection from Bump AI.');
  const pending = await GitHubOAuthState.findOneAndDelete({ _id: hashState(state), kind, expiresAt: { $gt: new Date() } }).lean();
  if (!pending) throw new GitHubError('This GitHub connection request expired. Start it again.');
  const destination = new URL(pending.returnTo || '/settings/git', config.origin);
  let stage = 'authorization';
  try {
    if (typeof code !== 'string') throw new GitHubError('GitHub authorization was cancelled.');
    await requireGitHubWorkspace(pending.workspaceId, pending.userId, kind === 'git');
    stage = 'exchange';
    const token = await exchangeGitHubCode(kind, { code, verifier: pending.verifier ?? undefined });
    stage = 'storage';
    await saveGitHubAccount({ workspaceId: pending.workspaceId, userId: pending.userId, kind, token, method: 'oauth', label: pending.label ?? undefined, accountId: pending.accountId ?? undefined, sharing: pending.shareWorkspace ? 'workspace' : pending.sharedWith?.length ? 'people' : 'private', sharedWith: pending.sharedWith });
    destination.searchParams.set('github', 'connected');
  } catch (error) {
    console.warn('[GitHub] OAuth completion failed.', { kind, stage, status: error instanceof GitHubError ? error.status : 503 });
    destination.searchParams.set('github', 'error');
  }
  return destination.href;
}

export async function accountInstallations(accountId: string, workspaceId: string, userId: string) {
  if (useGitHubBroker()) return githubBroker<Awaited<ReturnType<typeof listGitHubInstallations>>>('installations', { accountId, workspaceId, userId });
  const { token } = await accountToken(accountId, workspaceId, userId, 'git');
  return listGitHubInstallations(token);
}

export async function ownedInstallation(accountId: string, workspaceId: string, userId: string, installationId: number) {
  const account = await GitHubAccount.findOne({ _id: accountId, workspaceId, userId, kind: 'git' }).select('login').lean();
  if (!account) throw new GitHubError('Choose a connection you own.', 403);
  const installation = (await accountInstallations(accountId, workspaceId, userId)).find(item => item.id === installationId);
  if (!installation) throw new GitHubError('Select an authorized GitHub installation.', 403);
  if (installation.repository_selection !== 'all') throw new GitHubError('Allow access to all repositories on this installation so Bump AI can create and sync a new repository.', 409);
  if (installation.account.type === 'User' && installation.account.login.toLowerCase() !== account.login.toLowerCase()) throw new GitHubError('Choose an installation you own.', 403);
  return installation;
}

export async function createConnectedRepository(projectId: string, workspaceId: string, userId: string) {
  type Created = { id: number; name: string; default_branch: string; owner: { login: string } };
  if (useGitHubBroker()) return githubBroker<Created>('create-repository', { projectId, workspaceId, userId });
  const pending = await GitHubRepository.findOne({ projectId, workspaceId, status: 'initializing', repoId: { $exists: false } }).lean();
  if (!pending) throw new GitHubError('No repository creation is pending.', 409);
  const installation = await ownedInstallation(pending.accountId, workspaceId, userId, pending.installationId);
  if (pending.owner !== installation.account.login) throw new GitHubError('Installation owner changed.', 409);
  const { token } = await accountToken(pending.accountId, workspaceId, userId, 'git');
  return githubRequest<Created>(token, installation.account.type === 'User' ? '/user/repos' : `/orgs/${encodeURIComponent(pending.owner)}/repos`, 'POST',
    { name: pending.name, private: true, auto_init: true, description: 'Project synchronized with Bump AI' });
}
