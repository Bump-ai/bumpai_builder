import { createHash } from 'node:crypto';
import type { IProjectMetadata } from '../../models/ProjectMetadata.mongoose.js';
import { GitHubAccount, GitHubApiLink, GitHubApproval, GitHubRepository } from '../../models/GitHub.mongoose.js';
import { checkProjectAccess } from '../../utils/workspaceUtils.js';
import { accountToken, githubObjectId, visibleGitHubAccounts, requireGitHubWorkspace } from './accounts.js';
import { githubRequest, GitHubError } from './client.js';
import { githubBroker, useGitHubBroker } from './broker.js';
import { repoPath, validGitBranch } from './source.js';

export const githubOperations = {
  github_repositories: { method: 'GET', path: '/user/repos', description: 'List repositories accessible to this GitHub connection.', write: false },
  github_repository: { method: 'GET', path: '/repos/{owner}/{repo}', description: 'Read repository details.', write: false },
  github_issues: { method: 'GET', path: '/repos/{owner}/{repo}/issues', description: 'List repository issues and pull requests.', write: false },
  github_pull_requests: { method: 'GET', path: '/repos/{owner}/{repo}/pulls', description: 'List repository pull requests.', write: false },
  github_pull_request: { method: 'GET', path: '/repos/{owner}/{repo}/pulls/{number}', description: 'Read a pull request.', write: false },
  github_pull_request_files: { method: 'GET', path: '/repos/{owner}/{repo}/pulls/{number}/files', description: 'Read files changed by a pull request.', write: false },
  github_commits: { method: 'GET', path: '/repos/{owner}/{repo}/commits', description: 'Read repository commits. Pass ref for a branch or commit; otherwise uses the default branch.', write: false },
  github_file: { method: 'GET', path: '/repos/{owner}/{repo}/contents/{path}', description: 'Read a source file at a specific ref.', write: false },
  github_create_issue: { method: 'POST', path: '/repos/{owner}/{repo}/issues', description: 'Create a repository issue.', write: true },
  github_create_pull_request: { method: 'POST', path: '/repos/{owner}/{repo}/pulls', description: 'Open a pull request between existing branches.', write: true },
} as const;
type Operation = keyof typeof githubOperations;
export type GitHubGatewayInput = { owner?: string; repo?: string; number?: number; path?: string; ref?: string; page?: number; state?: string; title?: string; body?: string; head?: string; base?: string };

export function githubGatewayRequest(operation: string, input: GitHubGatewayInput = {}) {
  if (!Object.hasOwn(githubOperations, operation)) throw new GitHubError('Choose a supported GitHub operation.');
  const spec = githubOperations[operation as Operation];
  let path = spec.path as string;
  const allowed = new Set(['owner', 'repo', 'number', 'path', 'ref', 'page', 'state', 'title', 'body', 'head', 'base']);
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.has(key))) throw new GitHubError('Invalid GitHub request.');
  if (operation !== 'github_repositories') {
    for (const value of [input.owner, input.repo]) if (typeof value !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(value) || value === '.' || value === '..') throw new GitHubError('Provide a valid repository owner and name.');
    path = path.replace('/repos/{owner}/{repo}', repoPath(input.owner!, input.repo!));
  }
  if (path.includes('{number}')) {
    if (!Number.isSafeInteger(input.number) || input.number! < 1) throw new GitHubError('Provide a positive pull request number.');
    path = path.replace('{number}', String(input.number));
  }
  const query = new URLSearchParams();
  if (operation === 'github_file') {
    if (typeof input.path !== 'string' || !input.path || input.path.length > 500 || input.path.split('/').some(p => !p || p === '.' || p === '..') || /[\\\x00-\x1f]/.test(input.path)) throw new GitHubError('Provide a repository-relative file path.');
    path = path.replace('{path}', input.path.split('/').map(encodeURIComponent).join('/'));
    if (input.ref !== undefined) { if (!validGitBranch(input.ref)) throw new GitHubError('Provide a valid ref.'); query.set('ref', input.ref); }
  }
  if (['github_repositories', 'github_issues', 'github_pull_requests', 'github_pull_request_files', 'github_commits'].includes(operation)) {
    if (input.page !== undefined && (!Number.isSafeInteger(input.page) || input.page < 1 || input.page > 1000)) throw new GitHubError('Page must be between 1 and 1000.');
    query.set('per_page', '30'); query.set('page', String(input.page || 1));
  }
  if (operation === 'github_commits' && input.ref !== undefined) {
    if (!validGitBranch(input.ref)) throw new GitHubError('Provide a valid ref.');
    query.set('sha', input.ref);
  }
  if (input.state !== undefined && ['github_issues', 'github_pull_requests'].includes(operation)) {
    if (!['open', 'closed', 'all'].includes(input.state)) throw new GitHubError('Choose open, closed, or all.'); query.set('state', input.state);
  }
  let body: Record<string, string> | undefined;
  if (spec.write) {
    if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 256 || (input.body !== undefined && (typeof input.body !== 'string' || input.body.length > 10000))) throw new GitHubError('Provide a title up to 256 characters and a body up to 10,000 characters.');
    body = { title: input.title.trim(), body: input.body || '' };
    if (operation === 'github_create_pull_request') {
      if (!validGitBranch(input.head) || !validGitBranch(input.base) || input.head === input.base) throw new GitHubError('Choose two different valid branches.');
      Object.assign(body, { head: input.head, base: input.base });
    }
  }
  return { ...spec, path: path + (query.size ? `?${query}` : ''), body };
}

export async function githubApiState(project: IProjectMetadata, userId: string) {
  const workspaceId = String(project.workspaceId);
  await requireGitHubWorkspace(workspaceId, userId);
  const [accounts, link, repository] = await Promise.all([
    GitHubAccount.find({ workspaceId, ...visibleGitHubAccounts(userId), kind: 'api' }).lean(),
    GitHubApiLink.findOne({ projectId: String(project._id), workspaceId }).lean(),
    GitHubRepository.findOne({ projectId: String(project._id), workspaceId }).select('owner name branch nextBranch status head checkpoint').lean(),
  ]);
  const sync = repository ? { owner: repository.owner, repo: repository.name, branch: repository.branch, nextBranch: repository.nextBranch,
    status: repository.status, head: repository.head, pendingLocalChanges: project.lastCheckpointId !== repository.checkpoint,
    instructions: 'Source sync waits until the active Builder run ends. If local changes are pending, finish this run and report that sync is pending; do not sleep, poll GitHub repeatedly, or push with shell commands. After sync completes, a follow-up can open a PR between existing branches.' } : null;
  return { currentId: link?.accountId, sync, connections: accounts.map(a => ({ id: String(a._id), connector: 'github', name: a.label || a.login,
    sharing: a.shareWorkspace || a.sharedWith?.length ? 'shared' : 'private', scopes: a.scopes, status: a.enabled === false ? 'disabled' : a.needsReconnect ? 'reconnect' : 'connected',
    approval: a.allowWrites ? 'allow' : 'ask', method: a.method, enabled: a.enabled !== false, linked: String(a._id) === link?.accountId })) };
}

async function linkedAccount(project: IProjectMetadata, userId: string, id: string) {
  if (!githubObjectId(id) || !await GitHubApiLink.exists({ projectId: String(project._id), workspaceId: String(project.workspaceId), accountId: id })) throw new GitHubError('Link this GitHub API connection to the project in Connectors first.', 409);
  await requireGitHubWorkspace(String(project.workspaceId), userId);
  if (!(await checkProjectAccess(project, userId)).hasAccess) throw new GitHubError('Project access is required.', 403);
  const account = await GitHubAccount.findOne({ _id: id, workspaceId: String(project.workspaceId), ...visibleGitHubAccounts(userId), kind: 'api' }).lean();
  if (!account) throw new GitHubError('This connection is unavailable to your account.', 403);
  if (account.enabled === false) throw new GitHubError('Enable this connection in GitHub API settings before using it.', 409);
  return account;
}

// Return only selected public API fields; authentication headers and token-bearing URLs never enter tool output.
export function summarizeGitHub(value: unknown, depth = 0): unknown {
  if (depth > 3 || value === null || value === undefined) return null;
  if (typeof value === 'string') return value.slice(0, 16000);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 30).map(item => summarizeGitHub(item, depth + 1));
  if (typeof value !== 'object') return null;
  const fields = ['id', 'number', 'name', 'full_name', 'title', 'body', 'state', 'private', 'default_branch', 'html_url', 'description', 'merged', 'mergeable', 'changed_files', 'additions', 'deletions', 'filename', 'previous_filename', 'status', 'patch', 'sha', 'ref', 'message', 'encoding', 'content', 'size', 'type', 'path', 'login', 'created_at', 'updated_at', 'commit', 'user', 'head', 'base'];
  return Object.fromEntries(Object.entries(value).filter(([key]) => fields.includes(key)).map(([key, item]) => [key, summarizeGitHub(item, depth + 1)]));
}

export async function githubGatewayCall(project: IProjectMetadata, userId: string, id: string, operation: string, input: GitHubGatewayInput = {}) {
  if (useGitHubBroker()) return githubBroker('gateway', { projectId: String(project._id), userId, connectionId: id, operation, input });
  const account = await linkedAccount(project, userId, id);
  const request = githubGatewayRequest(operation, input);
  const timeline = { kind: 'connector', connector: 'GitHub API', text: request.description, connectionId: id, connectionName: account.label || account.login,
    method: request.method, path: request.path, headers: { Accept: 'application/vnd.github+json', ...(request.body ? { 'Content-Type': 'application/json' } : {}) }, ...(request.body ? { body: request.body } : {}) };
  if (request.write && !account.allowWrites) {
    const requestKey = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const match = { projectId: String(project._id), workspaceId: String(project.workspaceId), userId, accountId: id, accountVersion: account.updatedAt, requestKey, status: 'pending' as const };
    const pending = await GitHubApproval.findOne({ ...match, expiresAt: { $gt: new Date() } }) || await GitHubApproval.create({ ...match, operation, input, expiresAt: new Date(Date.now() + 30 * 60_000) });
    return { success: false, status: 'awaiting_user', timeline: { ...timeline, outcome: 'Waiting for approval.' }, connectorRequest: {
      id: String(pending._id), kind: 'github-approval', connectionId: id, name: account.label || account.login, description: request.description, method: request.method, path: request.path,
    }, instructions: 'Stop and wait for the approval card. It executes the exact request once; do not repeat the write after approval.' };
  }
  try {
    const { token } = await accountToken(id, String(project.workspaceId), account.userId, 'api');
    const result = summarizeGitHub(await githubRequest(token, request.path, request.method, request.body));
    return { success: true, result, timeline: { ...timeline, outcome: 'Completed.' } };
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    if (error.status === 401) await GitHubAccount.updateOne({ _id: id }, { $set: { needsReconnect: true } });
    return { success: false, error: error.message, timeline: { ...timeline, outcome: error.message },
      ...([401, 403].includes(error.status) ? { connectorRequest: { id, kind: 'github-reconnect', connectionId: id, name: account.label || account.login,
        description: error.status === 401 ? 'GitHub authorization has expired or been revoked. Reconnect this account.' : 'GitHub denied access. Check repository selection, token permissions, organization authorization, and rate limits before retrying.', method: request.method, path: request.path }, instructions: 'Ask the user to open GitHub API settings to check the connection. Do not bypass the gateway.' } : {}) };
  }
}

export async function decideGitHubRequest(project: IProjectMetadata, userId: string, id: string, decision?: string) {
  if (useGitHubBroker()) return githubBroker('decision', { projectId: String(project._id), userId, id, decision });
  if (!githubObjectId(id)) throw new GitHubError('Invalid request.');
  const filter = { _id: id, projectId: String(project._id), workspaceId: String(project.workspaceId), userId };
  const pending = await GitHubApproval.findOne(filter).lean();
  if (!pending) throw new GitHubError('This request is unavailable.', 404);
  if (!decision) return { status: pending.status === 'pending' && pending.expiresAt < new Date() ? 'expired' : pending.status, ...(pending.status === 'pending' ? { details: githubGatewayRequest(pending.operation, pending.input) } : {}), result: pending.result };
  if (!['approve', 'always', 'skip'].includes(decision) || pending.status !== 'pending' || pending.expiresAt < new Date()) throw new GitHubError('This request expired or was already handled.', 409);
  const account = await linkedAccount(project, userId, pending.accountId);
  if (decision === 'always' && account.userId !== userId) throw new GitHubError('Only the connection owner can change the approval setting.', 403);
  if (account.updatedAt.getTime() !== pending.accountVersion?.getTime()) throw new GitHubError('The connection changed. Ask the agent to request this action again.', 409);
  const claimed = await GitHubApproval.updateOne({ ...filter, status: 'pending' }, { $set: { status: decision === 'skip' ? 'skipped' : 'running' } });
  if (!claimed.modifiedCount) throw new GitHubError('This request is already being handled.', 409);
  if (decision === 'skip') return { status: 'skipped' };
  try {
    const request = githubGatewayRequest(pending.operation, pending.input);
    const { token } = await accountToken(pending.accountId, String(project.workspaceId), account.userId, 'api');
    const result = summarizeGitHub(await githubRequest(token, request.path, request.method, request.body));
    await GitHubApproval.updateOne(filter, { $set: { status: 'completed', result }, $unset: { input: 1 } });
    if (decision === 'always') await GitHubAccount.updateOne({ _id: account._id }, { $set: { allowWrites: true } });
    return { status: 'completed', result };
  } catch (error) {
    await GitHubApproval.updateOne(filter, { $set: { status: 'failed' } });
    throw error;
  }
}
