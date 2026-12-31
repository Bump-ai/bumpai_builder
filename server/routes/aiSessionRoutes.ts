import { createStorage } from '../local/storage.js';
import express from 'express';
import { pipeline } from 'stream/promises';
import { requireAuth, attachUser } from '../middleware/auth.js';
import { validateProjectOwnership } from '../middleware/projectOwnership.js';
import ProjectMetadata, { IProjectMetadata } from '../models/ProjectMetadata.mongoose.js';
import { Session, Project, BuildState } from '../models.js';
import { Task } from '../models/Task.mongoose.js';
import { checkProjectAccess } from '../utils/workspaceUtils.js';
import { loadConversationHistory } from '../conversation.js';
import { getBuildAssets } from '../services/GeneratedAssetService.js';
import BuilderRunRevision from '../models/BuilderRunRevision.mongoose.js';
import { activeRequests } from '../ai-engine/index.js';
import { broadcastCancelRequest, getSessionGenerationState } from '../services/SocketManager.js';
import { getProjectsBucketName } from '../utils/runtimeStorageConfig.js';
import { getVerifiedRestoreArtifact } from '../services/checkpoints/restoreArtifact.js';
import { hasBuiltProjectPreview } from '../services/checkpoints/starter.js';
import {
  prepareProjectZipExport,
  projectExportFilename,
  ProjectExportError,
} from '../services/ProjectExportService.js';

const router = express.Router();

router.use(requireAuth, attachUser);

// ------------------------------------------------------------------
// AI SESSION ENDPOINTS
// ------------------------------------------------------------------

router.get('/history/:sessionId', async (req: express.Request, res: express.Response) => {
  try {
    const sessionId = req.params.sessionId as string;
    // @ts-ignore
    const userId = req.userId as string;
    const session = await Session.findById(sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    
    const projectMeta = await ProjectMetadata.findById(session.projectMetadataId);
    const { hasAccess } = await checkProjectAccess(projectMeta, userId);
    
    if (!hasAccess) return res.status(403).json({ error: 'Access denied' });
    
    const history = await loadConversationHistory(sessionId);
    res.json({ history, total: history.length, hasMore: false });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch conversation history' });
  }
});

router.post('/cancel', async (req: express.Request, res: express.Response) => {
  try {
    const { sessionId } = req.body;
    // @ts-ignore
    const userId = req.userId as string;
    if (!sessionId) return res.status(400).json({ error: 'Session ID is required' });
    
    const session = await Session.findById(sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    
    const project = await ProjectMetadata.findById(session.projectMetadataId);
    const { hasAccess, role } = await checkProjectAccess(project, userId);

    if (!hasAccess) return res.status(403).json({ error: 'Access denied' });
    if (role === 'viewer') return res.status(403).json({ error: 'Viewers cannot cancel AI generations' });

    const controller = activeRequests.get(sessionId);
    if (controller) {
      controller.abort();
      activeRequests.delete(sessionId);
      res.json({ success: true, message: 'Cancellation request received and processed locally.' });
    } else {
      await broadcastCancelRequest(sessionId);
      res.json({ success: true, message: 'Cancel signal broadcasted to cluster.' });
    }
  } catch (error) {
    console.error('[Server] Error handling cancel:', error);
    res.status(500).json({ error: 'Failed to handle cancel' });
  }
});

router.post('/clear-memory', async (req: express.Request, res: express.Response) => {
  try {
    const { projectId } = req.body;
    // @ts-ignore
    const userId = req.userId as string;
    
    const projectMetadata = await ProjectMetadata.findById(projectId);
    const { hasAccess, role } = await checkProjectAccess(projectMetadata, userId);
    
    if (!hasAccess || role === 'viewer') {
      return res.status(403).json({ error: 'Access denied or project not found' });
    }
    
    await Session.updateMany({ project: projectMetadata.aiProjectId }, { $set: { chatHistory: [] } });
    await Project.findByIdAndUpdate(projectMetadata.aiProjectId, { aiMemory: '' });
    await Task.deleteMany({ projectId: projectMetadata.aiProjectId });
    projectMetadata.planInitialized = false;
    await projectMetadata.save();
    res.json({ success: true, message: 'Project memory reset successfully' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to clear memory' });
  }
});

// ------------------------------------------------------------------
// PROJECT MISC ENDPOINTS
// ------------------------------------------------------------------

router.get('/project/export/:projectId', validateProjectOwnership, async (req: express.Request, res: express.Response) => {
    let cleanup: (() => Promise<void>) | undefined;
    try {
      // @ts-ignore
      const project = req.project as IProjectMetadata;
      const safeUserId = project.userId.replace(/\|/g, '_');
      const bucketName = getProjectsBucketName();
      const projectArchivePath = `projects/user-${safeUserId}/project-${project.aiProjectId.toString()}/project.tar.gz`;

      const storage = createStorage();
      const bucket = storage.bucket(bucketName);
      
      const fileToDownload = project.lastCheckpointId
        ? (await getVerifiedRestoreArtifact(project.userId, project.aiProjectId.toString(), project.lastCheckpointId)).file
        : bucket.file(projectArchivePath);
      const [exists] = await fileToDownload.exists();
      if (!exists) {
        return res.status(409).json({ error: 'Project source is not available to export yet.' });
      }

      const filename = projectExportFilename(project.name, project._id.toString());
      const prepared = await prepareProjectZipExport(fileToDownload, filename);
      cleanup = prepared.cleanup;
      res.status(200);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${prepared.filename}"`);
      res.setHeader('Content-Length', String(prepared.size));
      res.setHeader('Cache-Control', 'private, no-store');
      await pipeline(prepared.stream, res);
    } catch (error: unknown) {
      console.error('Export error:', error);
      if (!res.headersSent) {
        const status = error instanceof ProjectExportError ? error.status : 500;
        const message = error instanceof ProjectExportError ? error.message : 'Failed to export project.';
        res.status(status).json({ error: message });
      }
    } finally {
      await cleanup?.().catch((error) => console.warn('Export cleanup warning:', error));
    }
});

router.get('/project/resume/:aiProjectId', async (req: express.Request, res: express.Response) => {
  try {
    const aiProjectId = req.params.aiProjectId;
    // @ts-ignore
    const userId = req.userId;

    if (!aiProjectId || typeof aiProjectId !== 'string') {
      return res.status(400).json({ error: 'Invalid project ID format' });
    }

    const projectMeta = await ProjectMetadata.findOne({ aiProjectId });
    if (!projectMeta) return res.status(404).json({ error: 'Project not found' });
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { hasAccess } = await checkProjectAccess(projectMeta, userId);
    if (!hasAccess) return res.status(403).json({ error: 'Access denied' });

    const lastSession = await Session.findOne({ project: aiProjectId }).sort({ updatedAt: -1 }).select('_id');
    if (!lastSession) return res.status(404).json({ error: 'No sessions found for this project.' });

    const sessionId = lastSession._id.toString();

    const { isAiActive, activeRequest } = await getSessionGenerationState(sessionId);
    const resumeState = {
      sessionId,
      isAiActive,
      activeRequest,
      hasSuccessfulBuild: hasBuiltProjectPreview(projectMeta),
    };

    if (req.query.stateOnly === 'true') {
      return res.json(resumeState);
    }

    const history = await loadConversationHistory(sessionId, activeRequest?.requestId);
    // Only restore assets belonging to this conversation; clearing memory
    // must not bring old image cards back into an empty chat.
    const requestIds = [...new Set<string>(history.map(message => message.requestId)
      .filter((id): id is string => typeof id === 'string' && Boolean(id)))];
    if (activeRequest) requestIds.push(activeRequest.requestId);
    const [generatedAssets, runs] = await Promise.all([
      getBuildAssets(String(projectMeta._id), requestIds),
      BuilderRunRevision.find({ projectId: aiProjectId, sessionId, requestId: { $in: requestIds }, title: { $exists: true } })
        .select('requestId title beforeCheckpointId afterCheckpointId outcome directCodePaths').lean(),
    ]);
    const runCards = Object.fromEntries(runs.filter(run => run.title).map(run => [run.requestId, {
      title: run.title, savedSource: run.outcome === 'completed' && Boolean(run.afterCheckpointId && run.afterCheckpointId !== run.beforeCheckpointId),
      ...(run.directCodePaths ? { revision: run.afterCheckpointId, fileCount: run.directCodePaths.length } : {}),
    }]));
    res.json({ ...resumeState, history, generatedAssets, runCards });
  } catch (error) {
    res.status(500).json({ error: 'An unexpected error occurred.' });
  }
});

export default router;
