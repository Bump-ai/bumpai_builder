// File: server/middleware/projectOwnership.ts
import { Request, Response, NextFunction } from 'express';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { checkProjectAccess } from '../utils/workspaceUtils.js';
import mongoose from 'mongoose'; 

declare global {
  namespace Express {
    interface Request {
      project?: any;
      shareTokenRole?: 'viewer';
      shareTokenProjectId?: string;
      userProjectRole?: 'owner' | 'admin' | 'editor' | 'viewer' | 'none';
    }
  }
}

const previewCommentRequests = new WeakSet<Request>();

/** Signed-in project viewers can leave feedback on explicitly opted-in routes. */
export function validateProjectCommentAccess(req: Request, res: Response, next: NextFunction) {
  previewCommentRequests.add(req);
  return validateProjectOwnership(req, res, next);
}

export async function validateProjectOwnership(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const projectId = req.params.projectId as string;

    if (!projectId || projectId === 'undefined' || projectId === 'null') {
      return res.status(400).json({ error: 'Project ID required' });
    }

    if (!mongoose.Types.ObjectId.isValid(projectId)) {
      return res.status(400).json({ error: 'Invalid Project ID format' });
    }

    if (req.shareTokenProjectId && req.shareTokenProjectId === projectId) {
      const project = await ProjectMetadata.findOne({
        $or: [{ _id: projectId }, { aiProjectId: projectId }],
        status: { $ne: 'deleted' }
      });

      if (!project) {
        return res.status(404).json({
          error: 'Project not found',
          message: 'You do not have access to this project or it does not exist.'
        });
      }

      const isWriteRequest = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method);
      const isViewerReadFiles = req.method === 'POST' && req.originalUrl?.includes('/files/read');
      if (isWriteRequest && !isViewerReadFiles) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Share link viewers are not allowed to modify projects.'
        });
      }

      req.project = project;
      return next();
    }

    const userId = req.userId;

    if (!userId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const project = await ProjectMetadata.findOne({
      $or: [{ _id: projectId }, { aiProjectId: projectId }],
      status: { $ne: 'deleted' }
    });

    if (!project) {
      return res.status(404).json({
        error: 'Project not found',
        message: 'You do not have access to this project or it does not exist.'
      });
    }

    const { hasAccess, role } = await checkProjectAccess(project, userId);

    if (!hasAccess) {
      return res.status(404).json({
        error: 'Project not found',
        message: 'You do not have access to this project or it does not exist.'
      });
    }

    req.userProjectRole = role;

    const isWriteRequest = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method);
    const isViewerReadFiles = req.method === 'POST' && req.originalUrl?.includes('/files/read');
    if (isWriteRequest && role === 'viewer' && !isViewerReadFiles && !previewCommentRequests.has(req)) {
       return res.status(403).json({ 
         error: 'Forbidden', 
         message: 'Viewers are not allowed to modify projects.' 
       });
    }

    const isPublishAction = req.originalUrl?.includes('/publish') || req.originalUrl?.includes('/unpublish') || req.originalUrl?.includes('/domain');
    if (isPublishAction) {
      const allowedRolesByLevel: Record<string, string[]> = {
        owner: ['owner'],
        admin: ['owner', 'admin'],
        editor: ['owner', 'admin', 'editor'],
      };

      let canPublish = false;
      if (project.workspaceId) {
        try {
          const Workspace = (await import('../models/Workspace.mongoose.js')).default;
          const WorkspaceMember = (await import('../models/WorkspaceMember.mongoose.js')).default;
          const workspace = await Workspace.findById(project.workspaceId);
          const publishLevel = workspace?.publishAccessLevel || 'admin';
          const allowedRoles = allowedRolesByLevel[publishLevel] || ['owner', 'admin'];

          const membership = await WorkspaceMember.findOne({ workspaceId: project.workspaceId, userId });
          if (membership && allowedRoles.includes(membership.role)) {
            canPublish = true;
          }
        } catch (err) {
          console.error('[Security] Publish access check error:', err);
        }
      }

      if (!canPublish) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'You do not have permission to publish this project.'
        });
      }
    }

    req.project = project;
    next();
  } catch (error) {
    console.error('[Security] Ownership validation error:', error);
    res.status(500).json({ error: 'Failed to validate project ownership' });
  }
}
