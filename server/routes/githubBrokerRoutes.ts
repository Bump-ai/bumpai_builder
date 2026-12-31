import { AppDatabaseError } from '../services/app-database/config.js';
import express from 'express';
import rateLimit from 'express-rate-limit';
import Project from '../models/ProjectMetadata.mongoose.js';
import { checkProjectAccess } from '../utils/workspaceUtils.js';
import { GitHubError } from '../services/github/client.js';
import { withGitHubBroker } from '../services/github/broker.js';
import { accountInstallations, completeGitHubOAuth, createConnectedRepository, githubObjectId, requireGitHubWorkspace, saveGitHubAccount } from '../services/github/accounts.js';
import { decideGitHubRequest, githubGatewayCall } from '../services/github/gateway.js';

const router = express.Router();
router.use(rateLimit({ windowMs: 60_000, limit: 300 }));
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
// Signed, replay-protected Main requests; user credentials never leave this service.
router.post('/:operation', async (req, res) => {
  try {
    const result = await withGitHubBroker(async () => {
      const operation = String(req.params.operation), input = req.body || {};
      const invalid = () => new GitHubError('Invalid GitHub connector request.');
      if (operation === 'complete') {
        if (!['git', 'api'].includes(input.kind) || typeof input.state !== 'string' || !/^[\w-]{43}$/.test(input.state) ||
          (input.code != null && (typeof input.code !== 'string' || input.code.length > 4096))) throw invalid();
        return completeGitHubOAuth(input.kind, input.state, input.code);
      }
      if (typeof input.userId !== 'string' || !input.userId || input.userId.length > 200) throw invalid();
      if (operation === 'installations' || operation === 'save-account') {
        if (!githubObjectId(input.workspaceId)) throw invalid();
        await requireGitHubWorkspace(input.workspaceId, input.userId, operation === 'installations');
        if (operation === 'installations') {
          if (!githubObjectId(input.accountId)) throw invalid();
          return accountInstallations(input.accountId, input.workspaceId, input.userId);
        }
        if (input.kind !== 'api' || input.method !== 'token' || typeof input.token?.access_token !== 'string' ||
          !/^(gh[pousr]_|github_pat_)[A-Za-z0-9_]{15,300}$/.test(input.token.access_token) ||
          (input.label !== undefined && (typeof input.label !== 'string' || input.label.length > 80))) throw invalid();
        return saveGitHubAccount({ workspaceId: input.workspaceId, userId: input.userId, kind: 'api', method: 'token',
          token: { access_token: input.token.access_token }, label: input.label, accountId: input.accountId, sharing: input.sharing, sharedWith: input.sharedWith });
      }
      if (!['create-repository', 'gateway', 'decision'].includes(operation) || !githubObjectId(input.projectId)) throw invalid();
      const project = await Project.findOne({ _id: input.projectId, status: { $ne: 'deleted' } });
      if (!project) throw new GitHubError('Project unavailable.', 403);
      const access = await checkProjectAccess(project, input.userId);
      if (!access.hasAccess || !['owner', 'admin', ...(operation === 'create-repository' ? [] : ['editor'])].includes(access.role)) throw new GitHubError('Project access denied.', 403);
      if (operation === 'create-repository') {
        await requireGitHubWorkspace(String(project.workspaceId), input.userId, true);
        return createConnectedRepository(String(project._id), String(project.workspaceId), input.userId);
      }
      if (operation === 'gateway') return githubGatewayCall(project, input.userId, input.connectionId, input.operation, input.input);
      if (input.decision !== undefined && !['approve', 'always', 'skip'].includes(input.decision)) throw invalid();
      return decideGitHubRequest(project, input.userId, input.id, input.decision);
    });
    return res.json(result);
  } catch (error) {
    const safe = error instanceof GitHubError ? error : error instanceof AppDatabaseError ? new GitHubError(error.message, error.statusCode) : new GitHubError('The GitHub credential service is temporarily unavailable.', 503);
    return res.status(safe.status).json({ error: safe.message });
  }
});
export default router;
