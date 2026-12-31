import express, { type Request, type Response } from 'express';
import { requireAuth, attachUser, requireActiveAccount } from '../middleware/auth.js';
import { GitHubAccount, GitHubApiLink, GitHubOAuthState, GitHubRepository } from '../models/GitHub.mongoose.js';
import { githubConfiguration, GitHubError, hashState, opaqueState, type GitHubKind, webhookSignatureValid } from '../services/github/client.js';
import { sharingMembers, validateAudience } from '../services/connectionSharing.js';
import { canCreateConnection, requireCreation } from '../services/connectorAdministration.js';
import { AppDatabaseError } from '../services/app-database/config.js';
import { accountInstallations, completeGitHubOAuth, githubObjectId, githubScopes, visibleGitHubAccounts, requireGitHubWorkspace, saveGitHubAccount } from '../services/github/accounts.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { checkProjectAccess } from '../utils/workspaceUtils.js';

export const githubWebhooks = express.Router();
githubWebhooks.post('/', express.raw({ type: 'application/json', limit: '2mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !webhookSignatureValid(req.body, req.get('x-hub-signature-256'), process.env.GITHUB_SYNC_WEBHOOK_SECRET)) return res.sendStatus(401);
  if (req.get('x-github-event') !== 'push') return res.sendStatus(202);
  let payload;
  try { payload = JSON.parse(req.body.toString('utf8')); } catch { return res.sendStatus(400); }
  if (typeof payload?.ref === 'string' && payload.ref.startsWith('refs/heads/') && Number.isSafeInteger(payload.repository?.id) && Number.isSafeInteger(payload.installation?.id)) {
    await GitHubRepository.updateMany({ repoId: payload.repository.id, installationId: payload.installation.id, branch: payload.ref.slice(11) }, { $min: { nextSyncAt: new Date() } });
  }
  return res.sendStatus(202);
});

function kindFor(value: unknown): GitHubKind {
  if (value !== 'git' && value !== 'api') throw new GitHubError('Unknown GitHub connection type.', 404);
  return value;
}

export function githubRouteError(error: unknown, res: Response) {
  if (error instanceof AppDatabaseError) return res.status(error.statusCode).json({ error: error.message });
  if (error instanceof GitHubError) return res.status(error.status).json({ error: error.message });
  console.warn('[GitHub] Integration request failed.');
  return res.status(503).json({ error: 'GitHub is temporarily unavailable. Try again shortly.' });
}

const router = express.Router();
router.get('/:kind/callback', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const kind = kindFor(req.params.kind);
    if (typeof req.query.state !== 'string') throw new GitHubError('Restart GitHub connection from Bump AI.');
    return res.redirect(303, await completeGitHubOAuth(kind, req.query.state, req.query.code));
  } catch (error) { return githubRouteError(error, res); }
});

router.use(requireAuth, attachUser, requireActiveAccount);
router.get('/:kind/accounts', async (req, res) => {
  try {
    const kind = kindFor(req.params.kind);
    const workspaceId = await requireGitHubWorkspace(req.query.workspaceId, req.userId!);
    const accounts = await GitHubAccount.find({ kind, workspaceId, ...(kind === 'api' ? visibleGitHubAccounts(req.userId!) : {}) }).lean();
    return res.json({
      members: kind === 'api' ? await sharingMembers(workspaceId, req.userId!) : [],
      canCreate: kind === 'git' || await canCreateConnection(workspaceId, req.userId!, 'github'),
      configured: Boolean(githubConfiguration(kind)),
      accounts: await Promise.all(accounts.map(async account => {
        const id = String(account._id);
        const links = kind === 'git' ? await GitHubRepository.countDocuments({ accountId: id }) : await GitHubApiLink.countDocuments({ accountId: id });
        return { id, sharing: account.shareWorkspace ? 'workspace' : account.sharedWith?.length ? 'people' : 'private', sharedWith: account.userId === req.userId ? account.sharedWith : [], githubId: account.githubId, login: account.login, label: account.label, method: account.method, scopes: account.scopes, updatedAt: account.updatedAt, own: account.userId === req.userId, links, allowWrites: account.allowWrites, enabled: account.enabled !== false, needsReconnect: Boolean(account.needsReconnect) };
      })),
    });
  } catch (error) { return githubRouteError(error, res); }
});

router.post('/:kind/start', async (req, res) => {
  try {
    const kind = kindFor(req.params.kind);
    const workspaceId = await requireGitHubWorkspace(req.body?.workspaceId, req.userId!, kind === 'git');
    const config = githubConfiguration(kind);
    if (!config) throw new GitHubError('GitHub OAuth is not configured in this environment.', 503);
    const state = opaqueState();
    const installing = kind === 'git' && req.body?.install === true;
    const verifier = installing ? undefined : opaqueState();
    const returnTo = typeof req.body?.returnTo === 'string' && /^(?:\/settings\/(?:git|connectors(?:\?connector=github)?)|\/projects\/[a-f0-9]{24}\/builder(?:\?view=(?:git|connectors))?)$/.test(req.body.returnTo)
      ? req.body.returnTo : kind === 'git' ? '/settings/git' : '/settings/connectors';
    const label = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 80) : undefined;
    const accountId = req.body?.accountId;
    if (kind === 'api' && !accountId) await requireCreation(workspaceId, req.userId!, 'github');
    if (accountId !== undefined && (!githubObjectId(accountId) || !await GitHubAccount.exists({ _id: accountId, workspaceId, userId: req.userId, kind }))) throw new GitHubError('Choose a connection you own.', 404);
    const scopes = Array.isArray(req.body?.scopes) ? req.body.scopes : ['repo', 'workflow'];
    if (kind === 'api' && scopes.some((scope: unknown) => !githubScopes.some(candidate => candidate === scope))) throw new GitHubError('Choose supported GitHub permissions.');
    const audience = kind === 'api' && !accountId ? await validateAudience(workspaceId, req.userId!, req.body?.sharing, req.body?.sharedWith) : {};
    await GitHubOAuthState.create({ ...audience, _id: hashState(state), kind, workspaceId, userId: req.userId, verifier, returnTo, label, accountId, expiresAt: new Date(Date.now() + 15 * 60_000) });
    const url = installing ? new URL(`https://github.com/apps/${config.slug}/installations/new`) : new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('state', state);
    if (!installing) {
      url.searchParams.set('client_id', config.clientId);
      url.searchParams.set('redirect_uri', config.callback);
      url.searchParams.set('code_challenge', hashState(verifier!));
      url.searchParams.set('code_challenge_method', 'S256');
      if (kind === 'api') url.searchParams.set('scope', [...new Set(['read:user', ...scopes])].join(' '));
    }
    return res.json({ url: url.href });
  } catch (error) { return githubRouteError(error, res); }
});

router.get('/:kind/accounts/:accountId/projects', async (req, res) => {
  try {
    const kind = kindFor(req.params.kind);
    const workspaceId = await requireGitHubWorkspace(req.query.workspaceId, req.userId!);
    if (!githubObjectId(req.params.accountId)) throw new GitHubError('Choose a GitHub connection.');
    const account = await GitHubAccount.findOne({ _id: req.params.accountId, workspaceId, kind,
      ...(kind === 'api' ? visibleGitHubAccounts(req.userId!) : {}) }).lean();
    if (!account) throw new GitHubError('This GitHub connection is unavailable.', 404);
    const filter = { accountId: String(account._id), workspaceId };
    const links = kind === 'git' ? await GitHubRepository.find(filter).select('projectId').lean() : await GitHubApiLink.find(filter).select('projectId').lean();
    const projects = await ProjectMetadata.find({ _id: { $in: links.map(link => link.projectId) }, workspaceId, status: { $ne: 'deleted' } }).lean();
    const visible = await Promise.all(projects.map(async project => (await checkProjectAccess(project, req.userId!)).hasAccess
      ? { id: String(project._id), name: project.name, own: project.userId === req.userId } : null));
    return res.json({ projects: visible.filter(Boolean) });
  } catch (error) { return githubRouteError(error, res); }
});

router.get('/git/accounts/:accountId/installations', async (req, res) => {
  try {
    const workspaceId = await requireGitHubWorkspace(req.query.workspaceId, req.userId!, true);
    return res.json({ installations: await accountInstallations(req.params.accountId, workspaceId, req.userId!) });
  } catch (error) { return githubRouteError(error, res); }
});

router.post('/api/token', async (req, res) => {
  try {
    const workspaceId = await requireGitHubWorkspace(req.body?.workspaceId, req.userId!);
    const access_token = req.body?.token;
    if (typeof access_token !== 'string' || !/^(?:ghp_|github_pat_)[A-Za-z0-9_]{15,300}$/.test(access_token)) throw new GitHubError('Enter a GitHub personal access token.');
    await saveGitHubAccount({ workspaceId, userId: req.userId!, kind: 'api', token: { access_token }, method: 'token',
      accountId: req.body?.accountId, sharing: req.body?.sharing, sharedWith: req.body?.sharedWith,
      label: typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 80) : undefined });
    return res.json({ success: true });
  } catch (error) { return githubRouteError(error, res); }
});

router.patch('/api/accounts/:accountId', async (req, res) => {
  try {
    const workspaceId = await requireGitHubWorkspace(req.body?.workspaceId, req.userId!);
    if (!githubObjectId(req.params.accountId)) throw new GitHubError('Choose a valid connection setting.');
    const change: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(req.body ?? {})) {
      if (key === 'workspaceId' || key === 'sharedWith' && req.body.sharing !== undefined) continue;
      if (key === 'sharing') { Object.assign(change, await validateAudience(workspaceId, req.userId!, value, req.body.sharedWith)); continue; }
      if ((key === 'allowWrites' || key === 'enabled') && typeof value === 'boolean') change[key] = value;
      else if (key === 'label' && typeof value === 'string' && value.trim() && value.length <= 80) change.label = value.trim();
      else throw new GitHubError('Choose a valid connection setting.');
    }
    if (!Object.keys(change).length) throw new GitHubError('Choose a setting to update.');
    const result = await GitHubAccount.updateOne({ _id: req.params.accountId, workspaceId, userId: req.userId, kind: 'api' }, { $set: change });
    if (!result.matchedCount) throw new GitHubError('This GitHub connection is unavailable.', 404);
    return res.json({ success: true });
  } catch (error) { return githubRouteError(error, res); }
});

router.delete('/:kind/accounts/:accountId', async (req: Request, res: Response) => {
  try {
    const kind = kindFor(req.params.kind);
    const workspaceId = await requireGitHubWorkspace(req.query.workspaceId, req.userId!, kind === 'git');
    if (!githubObjectId(req.params.accountId)) throw new GitHubError('Choose a GitHub connection.');
    const account = await GitHubAccount.findOneAndDelete({ _id: req.params.accountId, workspaceId, userId: req.userId, kind });
    if (!account) throw new GitHubError('This GitHub connection is unavailable.', 404);
    const filter = { accountId: req.params.accountId, workspaceId };
    if (kind === 'git') await GitHubRepository.deleteMany(filter);
    else await GitHubApiLink.deleteMany(filter);
    return res.json({ success: true });
  } catch (error) { return githubRouteError(error, res); }
});

export default router;
