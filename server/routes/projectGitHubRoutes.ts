import express from 'express';
import { GitHubAccount, GitHubApiLink, GitHubRepository } from '../models/GitHub.mongoose.js';
import { visibleGitHubAccounts, githubObjectId, requireGitHubWorkspace, setGitHubApiLink } from '../services/github/accounts.js';
import { githubConfiguration, GitHubError } from '../services/github/client.js';
import { connectGitHubProject, disconnectGitHubProject, githubProjectBranches, setGitHubBranch, syncGitHubProject } from '../services/github/sync.js';
import { githubRouteError } from './githubIntegrationRoutes.js';
import { decideGitHubRequest } from '../services/github/gateway.js';

const router = express.Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

const canManageGit = (role: unknown) => role === 'owner' || role === 'admin';
const canLinkApi = (role: unknown) => canManageGit(role) || role === 'editor';

router.get('/requests/:id', async (req, res) => {
  try { if (!canLinkApi(req.userProjectRole)) throw new GitHubError('Project editor access is required.', 403);
    return res.json(await decideGitHubRequest(req.project, req.userId!, String(req.params.id))); }
  catch (error) { return githubRouteError(error, res); }
});
router.post('/requests/:id', async (req, res) => {
  try { if (!canLinkApi(req.userProjectRole)) throw new GitHubError('Project editor access is required.', 403);
    if (!['approve', 'always', 'skip'].includes(req.body?.decision)) throw new GitHubError('Choose an approval decision.');
    return res.json(await decideGitHubRequest(req.project, req.userId!, String(req.params.id), req.body.decision)); }
  catch (error) { return githubRouteError(error, res); }
});

router.get('/git', async (req, res) => {
  try {
    const project = req.project;
    const link = await GitHubRepository.findOne({ projectId: String(project._id), workspaceId: String(project.workspaceId) }).lean();
    const canManage = canManageGit(req.userProjectRole);
    return res.json({ configured: Boolean(githubConfiguration('git')), canManage, workspaceId: project.workspaceId,
      repository: link && link.repoId ? { owner: link.owner, name: link.name, branch: link.branch, status: link.status, nextBranch: link.nextBranch,
        checkedAt: link.checkedAt, syncedAt: link.syncedAt, recoveryBranch: link.recoveryBranch } : null });
  } catch (error) { return githubRouteError(error, res); }
});

router.get('/git/branches', async (req, res) => {
  try { return res.json({ branches: await githubProjectBranches(req.project) }); }
  catch (error) { return githubRouteError(error, res); }
});

router.post('/git', async (req, res) => {
  try {
    if (!canManageGit(req.userProjectRole)) throw new GitHubError('Only project owners and admins can manage Git sync.', 403);
    const project = req.project;
    const action = req.body?.action;
    if (action === 'connect') {
      await requireGitHubWorkspace(String(project.workspaceId), req.userId!, true);
      if (!githubObjectId(req.body.accountId) || !Number.isSafeInteger(req.body.installationId) || req.body.installationId <= 0) throw new GitHubError('Choose a GitHub installation.');
      await connectGitHubProject(project, req.userId!, req.body.accountId, req.body.installationId);
    } else if (action === 'check') {
      await syncGitHubProject(project, true);
    } else if (action === 'switch' || action === 'create') {
      await setGitHubBranch(project, req.body.branch, action === 'create');
    } else if (action === 'disconnect') {
      await disconnectGitHubProject(project);
    } else {
      throw new GitHubError('Choose a GitHub sync action.');
    }
    return res.json({ success: true });
  } catch (error) { return githubRouteError(error, res); }
});

router.get('/api', async (req, res) => {
  try {
    const link = await GitHubApiLink.findOne({ projectId: String(req.project._id), workspaceId: String(req.project.workspaceId) }).lean();
    const account = link && await GitHubAccount.findOne({ _id: link.accountId, kind: 'api', workspaceId: link.workspaceId, ...visibleGitHubAccounts(req.userId!) }).lean();
    return res.json({ connectionId: account ? String(account._id) : null, canLink: canLinkApi(req.userProjectRole), workspaceId: req.project.workspaceId });
  } catch (error) { return githubRouteError(error, res); }
});

router.put('/api', async (req, res) => {
  try {
    if (!canLinkApi(req.userProjectRole)) throw new GitHubError('Project editor access is required.', 403);
    const { connectionId } = req.body || {};
    if (connectionId === null) {
      const workspaceId = await requireGitHubWorkspace(String(req.project.workspaceId), req.userId!);
      const projectId = String(req.project._id);
      const accounts = await GitHubAccount.find({ workspaceId, userId: req.userId, kind: 'api' }).select('_id').lean();
      const filter = canManageGit(req.userProjectRole) ? {} : { accountId: { $in: accounts.map(account => String(account._id)) } };
      await GitHubApiLink.deleteOne({ projectId, workspaceId, ...filter });
    } else {
      await setGitHubApiLink(req.project, req.userId!, connectionId);
    }
    return res.json({ success: true });
  } catch (error) { return githubRouteError(error, res); }
});

export default router;
