// File: server/routes/projectRoutes.ts
import express from 'express';
import { zipImportRoute } from './zipImportRoute.js';
import * as projectController from '../controllers/projectController.js';
import * as mobileController from '../controllers/mobileController.js';
import * as folderController from '../controllers/folderController.js';
import * as projectSettingsController from '../controllers/projectSettingsController.js';
import { requireAuth, attachUser, requireActiveAccount } from '../middleware/auth.js';
import { validateProjectCommentAccess, validateProjectOwnership } from '../middleware/projectOwnership.js';
import { authorizeInternalPreview } from '../middleware/internalPreviewAccess.js';
import { projectCreationLimiter } from '../middleware/rateLimiting.js';
import projectSupabaseRoutes from './projectSupabaseRoutes.js';
import projectUsersRoutes from './projectUsersRoutes.js';
import projectDatabaseRoutes from './projectDatabaseRoutes.js';
import projectSecurityRoutes from './projectSecurityRoutes.js';
import projectAnalyticsRoutes from './projectAnalyticsRoutes.js';
import { getProjectUsage } from '../billing/projectUsage.js';
import { usageRanges } from '../../src/lib/builder/project-usage.js';
import { resendRoutes } from './resendRoutes.js';
import projectGitHubRoutes from './projectGitHubRoutes.js';
import { shopifyProjectRoutes } from './shopifyRoutes.js';
import { projectStripeRoutes } from './projectStripeRoutes.js';
import { connectorLinkDecision } from '../services/connectorLinkRequests.js';
import { GitHubError } from '../services/github/client.js';
import { saveProjectFile, getProjectDiagnostics } from '../controllers/projectDraftController.js';
import { getBuilderRun, setBuilderRunFeedback } from '../controllers/projectQueries.js';
import * as previewComments from '../controllers/previewComments.js';
import { agentActionDecision } from '../services/agentPermissions.js';
import { AppDatabaseError } from '../services/app-database/config.js';
import { websiteImports } from './websiteImportRoutes.js';
import PreviewInspection from '../models/PreviewInspection.mongoose.js';

const router = express.Router();

router.route('/:projectId/agent-actions/:actionId')
  .all(requireAuth, attachUser, requireActiveAccount, validateProjectOwnership)
  .get(handleAgentAction).post(handleAgentAction);

async function handleAgentAction(req: express.Request, res: express.Response) {
  res.set('Cache-Control', 'private, no-store');
  try {
    if (req.method === 'POST' && !['approve', 'skip', 'always'].includes(req.body?.decision)) return res.status(400).json({ error: 'Choose an approval action.' });
    return res.json(await agentActionDecision(req.project, req.userId!, String(req.params.actionId), req.method === 'POST' ? req.body.decision : undefined));
  } catch (error) {
    if (error instanceof AppDatabaseError) return res.status(error.statusCode).json({ error: error.message, code: error.code });
    return res.status(503).json({ error: 'Builder approval is temporarily unavailable.' });
  }
}

// ==================================================================
// PRIVATE PREVIEW ROUTES
// Used by the Cloudflare Worker on sites.example.com to serve builder preview SPAs.
// Access requires either the current user's Auth0 access token or an active,
// project-scoped preview-share token.
// ==================================================================

// Express 5: Use RegExp for wildcard path matching to avoid PathError
router.get(/^\/([a-f0-9]{24})\/preview\/(.*)$/,
  (req, res, next) => {
    req.params.projectId = req.params[0];
    req.params.filePath = req.params[1];
    next();
  },
  authorizeInternalPreview,
  validateProjectOwnership,
  projectController.serveInternalPreview
);

router.get('/:projectId/preview',
  authorizeInternalPreview,
  validateProjectOwnership,
  projectController.serveInternalPreview
);

// --- PUBLIC SCREENSHOT (No auth required - for public profiles) ---
router.get('/screenshot/:aiProjectId',
  projectController.getScreenshotPublic
);

// --- PUBLIC SUBDOMAIN CHECK (No auth required — used by frontend live validation) ---
router.get('/check-subdomain',
  projectController.checkSubdomain
);

// ==================================================================
// PROTECTED ROUTES (Require Auth)
// ==================================================================
router.use(requireAuth, attachUser, requireActiveAccount);
router.use('/import/websites', websiteImports);
router.get('/:projectId/preview-inspections/:inspectionId/:view', validateProjectOwnership, async (req, res) => {
  const { inspectionId, view } = req.params;
  if (typeof inspectionId !== 'string' || !/^[a-f0-9-]{36}$/.test(inspectionId) || (view !== 'source' && view !== 'preview')) return res.sendStatus(404);
  const inspection = await PreviewInspection.findOne({
    _id: inspectionId, projectId: String(req.project!._id), expiresAt: { $gt: new Date() },
  }).select(view);
  const image = inspection?.[view];
  if (!image) return res.sendStatus(404);
  res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).type('jpeg').send(Buffer.from(image));
});
// Retired: the old single-page endpoint must not bypass page review and crawl policy.
router.post('/import/website-reference', (_req, res) => res.status(410).json({ error: 'Reload Bump AI to use the reviewed website import flow.' }));
router.use('/:projectId/supabase', validateProjectOwnership, projectSupabaseRoutes);
router.use('/:projectId/users', validateProjectOwnership, projectUsersRoutes);
router.use('/:projectId/database', validateProjectOwnership, projectDatabaseRoutes);
router.use('/:projectId/security', validateProjectOwnership, projectSecurityRoutes);
router.use('/:projectId/analytics', validateProjectOwnership, projectAnalyticsRoutes);
router.get('/:projectId/usage', validateProjectOwnership, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (!['owner', 'admin', 'editor'].includes(req.userProjectRole ?? '')) {
    res.sendStatus(403);
    return;
  }
  const range = usageRanges.find(days => String(days) === (req.query.days ?? '30'));
  if (!range) {
    res.status(400).json({ error: 'Choose a 7, 30, or 90 day range.' });
    return;
  }
  res.json(await getProjectUsage(req.project, range));
});
router.use('/:projectId/resend', validateProjectOwnership, resendRoutes(true));
router.use('/:projectId/github', validateProjectOwnership, projectGitHubRoutes);
router.use('/:projectId/payments', validateProjectOwnership, projectStripeRoutes);
router.use('/:projectId/shopify', validateProjectOwnership, shopifyProjectRoutes);
router.route('/:projectId/connector-links/:id').all(validateProjectOwnership).get(handleConnectorLink).post(handleConnectorLink);

async function handleConnectorLink(req: express.Request, res: express.Response) {
  res.set('Cache-Control', 'private, no-store');
  try {
    return res.json(await connectorLinkDecision(req.project, req.userId!, req.userProjectRole, String(req.params.id), req.method === 'POST' ? req.body ?? {} : undefined));
  } catch (error) {
    if (error instanceof AppDatabaseError) return res.status(error.statusCode).json({ error: error.message, code: error.code });
    if (error instanceof GitHubError) return res.status(error.status).json({ error: error.message });
    return res.status(503).json({ error: 'The connection request could not be completed. Try again.' });
  }
}
router.get('/:projectId/runs/:requestId', validateProjectOwnership, getBuilderRun);
router.put('/:projectId/runs/:requestId/feedback', validateProjectOwnership, setBuilderRunFeedback);
router.get('/:projectId/preview-comments', validateProjectOwnership, previewComments.listPreviewComments);
router.post('/:projectId/preview-comments', validateProjectCommentAccess, previewComments.addPreviewComment);
router.get('/:projectId/preview-comments/:commentId', validateProjectOwnership, previewComments.getPreviewComment);
router.post('/:projectId/preview-comments/:commentId/replies', validateProjectCommentAccess, previewComments.replyToPreviewComment);
router.patch('/:projectId/preview-comments/:commentId', validateProjectCommentAccess, previewComments.resolvePreviewComment);
router.patch('/:projectId/preview-comments/:commentId/messages/:messageId', validateProjectCommentAccess, previewComments.updatePreviewCommentMessage);

router.get('/:projectId/generated-assets/:assetId',
  validateProjectOwnership,
  projectController.getGeneratedAsset
);

// Create new project (clones template + creates AI project)
router.post('/',
  projectCreationLimiter,
  projectController.createProject
);
router.use('/import', zipImportRoute);

// List user's projects
router.get('/',
  projectController.getUserProjects
);

// Get specific project (validates ownership)
router.get('/:projectId',
  validateProjectOwnership,
  projectController.getProject
);

// Update project metadata
router.patch('/:projectId',
  validateProjectOwnership,
  projectController.updateProject
);

// Delete project (soft delete + cleanup)
router.delete('/:projectId',
  validateProjectOwnership,
  projectController.deleteProject
);

// Archive/restore project
router.post('/:projectId/archive',
  validateProjectOwnership,
  projectController.archiveProject
);

router.post('/:projectId/restore',
  validateProjectOwnership,
  projectController.restoreProject
);

router.post('/:projectId/publish',
  validateProjectOwnership,
  projectController.publishProject
);

router.patch('/:projectId/publish-visibility',
  validateProjectOwnership,
  projectController.updatePublishVisibility
);

router.post('/:projectId/unpublish',
  validateProjectOwnership,
  projectController.unpublishProject
);

// --- CHECKPOINTS ---
router.get('/:projectId/checkpoints',
  validateProjectOwnership,
  projectController.getCheckpoints
);

router.post('/:projectId/checkpoints/:checkpointId/restore',
  validateProjectOwnership,
  projectController.restoreCheckpoint
);

router.delete('/:projectId/checkpoints/:checkpointId',
  validateProjectOwnership,
  projectController.deleteCheckpoint
);

router.get('/:projectId/tasks',
  validateProjectOwnership,
  projectController.getProjectTasks
);

// Read-only source snapshot from the latest GCS checkpoint; no runner is allocated.
router.get('/:projectId/source-bundle',
  validateProjectOwnership,
  projectController.getSourceBundle
);

router.post('/:projectId/files/read',
  validateProjectOwnership,
  projectController.readProjectFile
);
router.post('/:projectId/files/save', validateProjectOwnership, saveProjectFile);
router.get('/:projectId/diagnostics', validateProjectOwnership, getProjectDiagnostics);

router.post('/:projectId/mobile/init',
  validateProjectOwnership,
  mobileController.initMobileEnv
);

router.post('/:projectId/mobile/start',
  validateProjectOwnership,
  mobileController.startMobileEnv
);

router.get('/:projectId/mobile/status',
  validateProjectOwnership,
  mobileController.getMobileStatus
);

// --- SECURE CHAT IMAGES ---
router.get('/:projectId/images/:imageName',
  validateProjectOwnership,
  projectController.getChatImage
);

// --- SCREENSHOTS ---
router.get('/:projectId/screenshot',
  validateProjectOwnership,
  projectController.getScreenshot
);

// --- PROJECT SETTINGS ---
router.get('/:projectId/settings',
  validateProjectOwnership,
  projectSettingsController.getProjectSettings
);

router.patch('/:projectId/workspace',
  validateProjectOwnership,
  projectSettingsController.transferProjectToWorkspace
);

router.patch('/:projectId/owner',
  validateProjectOwnership,
  projectSettingsController.transferProjectOwnership
);

router.get('/:projectId/credits',
  validateProjectOwnership,
  projectSettingsController.getProjectCredits
);

// --- FOLDER MANAGEMENT ---
router.patch('/:projectId/folder',
  validateProjectOwnership,
  folderController.moveProjectToFolder
);

export default router;
