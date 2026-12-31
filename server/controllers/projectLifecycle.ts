import { createStorage } from '../local/storage.js';
import { isLocalMode } from '../local/config.js';
// File: server/controllers/projectLifecycle.ts
import { Request, Response } from 'express';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import PreviewComment from '../models/PreviewComment.mongoose.js';
import { Project as AIProject, Session } from '../models.js';
import * as crypto from 'crypto';
import { CheckpointService } from '../services/CheckpointService.js';
import { viteServerManager } from '../services/vite/ViteServerManager.js';
import { mobileServerManager } from '../services/MobileServerManager.js';
import { processManager } from '../services/ProcessManager.js';
import { activeRequests } from '../ai-engine/index.js';
import { requestRunnerDeletionForProject } from '../services/runners/RunnerDeletionService.js';
import { getPublishedBucketName } from '../utils/runtimeStorageConfig.js';
import { prepareZipProject, ProjectArchiveError } from '../services/projectArchive.js';
import { initializeImportedCheckpoint } from '../services/checkpoints/create.js';
import { rm } from 'node:fs/promises';

const storageClient = createStorage();

// ==================================================================================
// BACKGROUND ACTIVATION (Fire-and-forget after createProject responds)
// ==================================================================================
async function activateProjectInBackground(
  projectMetadata: any,
  aiProject: any,
  session: any,
  userId: string
): Promise<void> {
  try {
    // 1. Copy template in GCS (creates checkpoint & latest project tar)
    let templateType = 'react-vite';
    try {
      const { AppTemplate } = await import('../models/AppTemplate.mongoose.js');
      const template = await AppTemplate.findById(projectMetadata.templateId).lean() as any;
      if (template && template.type) templateType = template.type;
    } catch (e) {}

    await CheckpointService.createInitialTemplateCheckpoint(
      userId,
      aiProject._id.toString(),
      session._id.toString(),
      templateType
    );

    // Runner allocation is deliberately lazy. Project creation prepares only
    // durable metadata and the initial checkpoint. An authenticated Builder
    // open/resume event is the first action allowed to request a runner.
    const exists = await ProjectMetadata.exists({ _id: projectMetadata._id });
    if (!exists) return;

    projectMetadata.status = 'active';
    await projectMetadata.save();
    console.log(`[ProjectLifecycle] ✅ Project ${projectMetadata._id} metadata and initial checkpoint are ready; no runner was allocated.`);

  } catch (bgError: any) {
    console.error(`[ProjectLifecycle] ❌ Project setup failed:`, bgError);
    if (bgError.name === 'DocumentNotFoundError') return;

    try {
      const exists = await ProjectMetadata.exists({ _id: projectMetadata._id });
      if (exists) {
        projectMetadata.status = 'deleted';
        await projectMetadata.save();
      }
    } catch (saveError) {
      console.error(`[ProjectLifecycle] ❌ Failed to update project status to deleted:`, saveError);
    }
  }
}

// ==================================================================================
// CREATE PROJECT
// ==================================================================================
export function createProject(req: Request, res: Response) {
  return createProjectFromSource(req, res);
}

export async function importProject(req: Request, res: Response) {
  if (!req.file) return res.status(400).json({ error: 'Choose a project ZIP file.' });
  try {
    if (!/\.zip$/i.test(req.file.originalname)) return res.status(400).json({ error: 'Choose a project ZIP file.' });
    return await createProjectFromSource(req, res, req.file.path);
  } finally {
    await rm(req.file.path, { force: true }).catch(() => console.warn('[ProjectLifecycle] Upload cleanup failed.'));
  }
}

async function createProjectFromSource(req: Request, res: Response, importPath?: string) {
  // @ts-ignore
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Authentication required' });

  const {
    name,
    description,
    templateId,
    workspaceId: requestedWorkspaceId,
    folderId: requestedFolderId,
  } = req.body;
  if (typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 120) {
    return res.status(400).json({ error: 'Project name must be between 1 and 120 characters' });
  }
  if (description !== undefined && (typeof description !== 'string' || description.length > 2000)) {
    return res.status(400).json({ error: 'Project description must be 2,000 characters or fewer' });
  }

  let aiProject: any, session: any, projectMetadata: any;
  let imported: Awaited<ReturnType<typeof prepareZipProject>> | undefined;

  try {
    console.log(`[ProjectLifecycle] Creating project for user ${userId}: "${name}"`);
    const safeUserId = userId.replace(/\|/g, '_');
    const agentSecret = process.env.RUNNER_POOL_V2 === 'true'
      ? undefined
      : crypto.randomBytes(32).toString('hex');

    let workspaceId = undefined;
    let projectVisibility: 'workspace' | 'invited' = 'workspace';
    if (requestedWorkspaceId) {
      const mongoose = await import('mongoose');
      if (typeof requestedWorkspaceId !== 'string' || !mongoose.default.isValidObjectId(requestedWorkspaceId)) {
        return res.status(400).json({ error: 'Invalid workspace ID' });
      }
      workspaceId = requestedWorkspaceId;
      try {
        const WorkspaceMember = (await import('../models/WorkspaceMember.mongoose.js')).default;
        const membership = await WorkspaceMember.findOne({ workspaceId, userId });
        if (!membership) {
          return res.status(403).json({ error: 'Access denied to the requested workspace' });
        }
        if (membership.role === 'viewer') {
          return res.status(403).json({ error: 'Viewers are not allowed to create projects' });
        }
        const Workspace = (await import('../models/Workspace.mongoose.js')).default;
        const workspace = await Workspace.findById(workspaceId);
        if (!workspace) {
          return res.status(404).json({ error: 'Workspace not found' });
        }
        if (workspace?.defaultProjectVisibility) {
          projectVisibility = workspace.defaultProjectVisibility;
        }
      } catch (err) {
        console.error('[ProjectLifecycle] Failed to authorize workspace project creation:', err);
        return res.status(503).json({ error: 'Unable to verify workspace access' });
      }
    } else {
      try {
        const WorkspaceMember = (await import('../models/WorkspaceMember.mongoose.js')).default;
        const member = await WorkspaceMember.findOne({ userId });
        if (member) {
          if (member.role === 'viewer') {
            return res.status(403).json({ error: 'Viewers are not allowed to create projects' });
          }
          workspaceId = member.workspaceId;
          const Workspace = (await import('../models/Workspace.mongoose.js')).default;
          const workspace = await Workspace.findById(workspaceId);
          if (workspace?.defaultProjectVisibility) {
            projectVisibility = workspace.defaultProjectVisibility;
          }
        }
      } catch (err) {
        console.warn('[ProjectLifecycle] Failed to fetch workspace for project creation:', err);
      }
    }

    let folderId = undefined;
    if (requestedFolderId) {
      const mongoose = require('mongoose');
      if (!mongoose.Types.ObjectId.isValid(requestedFolderId)) {
        return res.status(400).json({ error: 'Invalid folder ID' });
      }
      if (!workspaceId) {
        return res.status(400).json({ error: 'A workspace is required to create a project in a folder' });
      }

      const Folder = (await import('../models/Folder.mongoose.js')).default;
      const folder = await Folder.findOne({ _id: requestedFolderId, workspaceId });
      if (!folder) {
        return res.status(404).json({ error: 'Folder not found in the selected workspace' });
      }
      if (folder.visibility === 'personal' && folder.createdBy !== userId) {
        return res.status(403).json({ error: 'Cannot create a project in another member’s personal folder' });
      }
      folderId = folder._id;
    }

    imported = importPath ? await prepareZipProject(importPath) : undefined;
    projectMetadata = new ProjectMetadata({
      userId, creatorId: userId, workspaceId, folderId, name: name.trim(), description: description?.trim() || '', templateId,
      status: 'creating', projectPath: 'pending',
      aiProjectId: new (require('mongoose').Types.ObjectId)(),
      hasSuccessfulBuild: false, planInitialized: false,
      ...(agentSecret ? { agentSecret } : {}),
      visibility: projectVisibility
    });

    aiProject = new AIProject({ aiMemory: '', sessions: [], projectMetadataId: projectMetadata._id });
    projectMetadata.aiProjectId = aiProject._id;
    await aiProject.save();

    session = new Session({ chatHistory: [], project: aiProject._id, projectMetadataId: projectMetadata._id });
    await session.save();
    aiProject.sessions.push(session._id);
    await aiProject.save();

    const relativeUserDir = `user-${safeUserId}`;
    const relativeProjectDir = `${relativeUserDir}/project-${aiProject._id}`;
    projectMetadata.projectPath = relativeProjectDir;
    await projectMetadata.save();
    if (imported) {
      await initializeImportedCheckpoint(userId, String(aiProject._id), imported.open());
      projectMetadata.status = 'active';
      await projectMetadata.save();
    }

    res.status(201).json({
      success: true,
      project: {
        id: projectMetadata._id, name: projectMetadata.name,
        aiProjectId: aiProject._id, sessionId: session._id,
        projectPath: relativeProjectDir, status: projectMetadata.status,
        ...(imported ? { needsMigration: imported.needsMigration } : {}),
      }
    });

    // 🚀 Fire-and-forget activation
    if (!imported) void activateProjectInBackground(projectMetadata, aiProject, session, userId);
  } catch (error) {
    if (!(error instanceof ProjectArchiveError)) console.error('[ProjectLifecycle] Error creating project:', error);
    try {
      if (session) await Session.findByIdAndDelete(session._id);
      if (aiProject) await AIProject.findByIdAndDelete(aiProject._id);
      if (projectMetadata && !projectMetadata.isNew) await ProjectMetadata.findByIdAndDelete(projectMetadata._id);
    } catch (cleanupError) {}
    if (!res.headersSent) {
      if (error instanceof ProjectArchiveError) return res.status(400).json({ error: error.message });
      res.status(500).json({ error: importPath ? 'Failed to import project.' : 'Failed to create project' });
    }
  } finally {
    await imported?.dispose().catch(() => console.warn('[ProjectLifecycle] Temporary import cleanup failed.'));
  }
}

// ==================================================================================
// DELETE PROJECT
// ==================================================================================
export async function deleteProject(req: Request, res: Response) {
  const { projectId } = req.params;

  try {
    // @ts-ignore
    const projectMetadata = req.project;
    if (!projectMetadata) return res.status(404).json({ error: 'Project not found' });

    const aiProjectIdStr = projectMetadata.aiProjectId.toString();
    const userId = projectMetadata.userId;

    const priorStatus = projectMetadata.status;
    const priorDeletedAt = projectMetadata.deletedAt;
    const priorCheckpoints = projectMetadata.checkpoints;
    projectMetadata.status = 'deleted';
    projectMetadata.deletedAt = new Date();
    projectMetadata.checkpoints = [];
    await projectMetadata.save();

    // Project secrets do not live in PostgreSQL. Revoke their encrypted values
    // as soon as this project is marked deleted.
    const { purgeProjectSecrets } = await import('../services/app-database/secrets.js');
    try {
      const { disconnectShopify } = await import('../services/shopify/connection.js');
      await disconnectShopify(String(projectMetadata._id));
      await purgeProjectSecrets(String(projectMetadata._id));
      const { ProjectStripe, ProjectStripeOrder } = await import('../models/ProjectStripe.mongoose.js');
      await ProjectStripe.deleteMany({ projectId: String(projectMetadata._id) });
      await ProjectStripeOrder.deleteMany({ projectId: String(projectMetadata._id) });
    } catch (error) {
      projectMetadata.status = priorStatus;
      projectMetadata.deletedAt = priorDeletedAt;
      projectMetadata.checkpoints = priorCheckpoints;
      await projectMetadata.save();
      throw error;
    }

    console.log(`[ProjectLifecycle] 🛑 Stopping service...`);

    if (process.env.RUNNER_POOL_V2 === 'true') {
      await requestRunnerDeletionForProject(projectMetadata._id);
    } else {
      // Temporary legacy cleanup path until DEV Runner V2 acceptance is complete.
      const activeVite = (projectMetadata as any).activeVitePodId || aiProjectIdStr;
      const activeMobile = (projectMetadata as any).activeMobilePodId || aiProjectIdStr;
      await viteServerManager.deleteCloudServer(activeVite);
      if (!isLocalMode()) await mobileServerManager.deleteCloudServer(activeMobile);
    }
    await processManager.killProjectProcesses(aiProjectIdStr);

    // Abort active requests & delete sessions
    const aiProject = await AIProject.findById(projectMetadata.aiProjectId);
    if (aiProject && aiProject.sessions) {
      aiProject.sessions.forEach((sessId: any) => {
        const idString = sessId.toString();
        if (activeRequests.has(idString)) {
          activeRequests.get(idString)?.abort();
          activeRequests.delete(idString);
        }
      });
      await Session.deleteMany({ _id: { $in: aiProject.sessions } });
    }
    await AIProject.findByIdAndDelete(projectMetadata.aiProjectId);
    await PreviewComment.deleteMany({ projectId: projectMetadata._id }).catch(error => {
      console.error('[ProjectLifecycle] Could not delete preview comments:', error.message);
    });

    // Delete GCS checkpoints
    try {
      await CheckpointService.deleteProjectCheckpoints(userId, aiProjectIdStr);
    } catch (err: any) {
      console.error(`[ProjectLifecycle] ❌ GCS delete warning (checkpoints):`, err.message);
    }

    // Delete published files
    try {
      const publishedBucketName = getPublishedBucketName();
      const publishedBucket = storageClient.bucket(publishedBucketName);
      await publishedBucket.deleteFiles({ prefix: `project-${aiProjectIdStr}/` });
      console.log(`[ProjectLifecycle] 🗑️ Deleted published files for project: ${aiProjectIdStr}`);
    } catch (err: any) {
      console.error(`[ProjectLifecycle] ❌ GCS delete warning (published files):`, err.message);
    }

    // Remove deleted project from Profile showcaseProjects
    try {
      const { Profile } = await import('../models/Profile.mongoose.js');
      await Profile.updateMany(
        { 'showcaseProjects.projectId': projectMetadata._id.toString() },
        { $pull: { showcaseProjects: { projectId: projectMetadata._id.toString() } } }
      );
    } catch (err: any) {
      console.error(`[ProjectLifecycle] ❌ Failed to remove from Profile showcase:`, err.message);
    }

    // Remove deleted project from Workspace showcaseProjects
    try {
      const Workspace = (await import('../models/Workspace.mongoose.js')).default;
      await Workspace.updateMany(
        { 'showcaseProjects.projectId': projectMetadata._id.toString() },
        { $pull: { showcaseProjects: { projectId: projectMetadata._id.toString() } } }
      );
    } catch (err: any) {
      console.error(`[ProjectLifecycle] ❌ Failed to remove from Workspace showcase:`, err.message);
    }

    res.json({ success: true, message: 'Project successfully deleted' });

  } catch (error) {
    console.error('Error deleting project:', error);
    res.status(500).json({ error: 'Failed to delete project' });
  }
}
