import express from 'express';
import rateLimit from 'express-rate-limit';
import Project from '../models/ProjectMetadata.mongoose.js';
import { checkProjectAccess } from '../utils/workspaceUtils.js';
import { AppDatabaseError } from '../services/app-database/config.js';
import { withSearchConsoleBroker } from '../services/seo/broker.js';
import { beginSearchConsole, beginWorkspaceSearchConsole, completeSearchConsole, searchConsoleReport, searchConsoleSetup, searchConsoleCheck } from '../services/seo/searchConsole.js';
import { connectorState, gatewayCall, decideConnectorRequest, requireConnection, workspaceConnectorState } from '../services/seo/connector.js';

const router = express.Router();
router.use(rateLimit({ windowMs: 60_000, limit: 300 }));
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
// Mounted behind signed, replay-protected Main-to-broker authentication.
router.post('/:operation', async (req, res) => {
  try {
    const result = await withSearchConsoleBroker(async () => {
      const operation = String(req.params.operation), input = req.body || {};
      const invalid = () => new AppDatabaseError('Invalid connector request.', 'CONNECTOR_INPUT', 400);
      if (operation === 'complete') {
        if (typeof input.state !== 'string' || !/^[\w-]{43}$/.test(input.state) ||
          (input.code != null && (typeof input.code !== 'string' || input.code.length > 4096))) throw invalid();
        return completeSearchConsole(input.state, input.code);
      }
      if (typeof input.userId !== 'string' || !input.userId || input.userId.length > 200) throw invalid();
      if (operation === 'workspace-state' || operation === 'workspace-authorize') {
        if (typeof input.workspaceId !== 'string' || !/^[a-f\d]{24}$/.test(input.workspaceId)) throw invalid();
        return operation === 'workspace-state' ? workspaceConnectorState(input.workspaceId, input.userId)
          : beginWorkspaceSearchConsole(input.workspaceId, input.userId, input.options);
      }
      if (!['state', 'authorize', 'report', 'check', 'setup', 'gateway', 'decision'].includes(operation) ||
        typeof input.projectId !== 'string' || !/^[a-f\d]{24}$/.test(input.projectId)) throw invalid();
      const project = await Project.findOne({ _id: input.projectId, status: { $ne: 'deleted' } });
      if (!project) throw new AppDatabaseError('Project unavailable.', 'CONNECTOR_FORBIDDEN', 403);
      const access = await checkProjectAccess(project, input.userId);
      const manage = ['owner', 'admin'].includes(access.role);
      if (!access.hasAccess || (!['state', 'report', 'check'].includes(operation) && !manage))
        throw new AppDatabaseError('Project access denied.', 'CONNECTOR_FORBIDDEN', 403);
      if (operation === 'state') return connectorState(project, input.userId);
      if (operation === 'authorize') return beginSearchConsole(project, input.userId, input.manage === true, input.options);
      if (operation === 'gateway') return gatewayCall(project, input.userId, input.connectionId, input.operation, input.query, input.inspectionUrl);
      if (operation === 'decision') {
        if (input.decision !== undefined && !['approve', 'skip'].includes(input.decision)) throw invalid();
        return decideConnectorRequest(project, input.userId, input.id, input.decision);
      }
      if (operation === 'report' || operation === 'check') {
        // Unconnected projects have no private provider data to authorize.
        const { getConnection } = await import('../services/seo/searchConsole.js');
        if (await getConnection(project)) await requireConnection(project, input.userId);
        return operation === 'report' ? searchConsoleReport(project, manage, input.query || {}) : (await searchConsoleCheck(project)) ?? null;
      }
      await requireConnection(project, input.userId);
      if (!['prepare', 'verify', 'sitemap'].includes(input.action)) throw invalid();
      return searchConsoleSetup(project, input.action);
    });
    res.json(result);
  } catch (error) {
    const safe = error instanceof AppDatabaseError ? error : new AppDatabaseError('Search Console credential service is temporarily unavailable.', 'CONNECTOR_BROKER_ERROR', 503);
    res.status(safe.statusCode).json({ error: safe.message, code: safe.code });
  }
});
export default router;
