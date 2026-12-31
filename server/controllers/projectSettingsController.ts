import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { updatePublication, PublicationLimitError } from '../services/publicationCapacity.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import Workspace from '../models/Workspace.mongoose.js';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import { Profile } from '../models/Profile.mongoose.js';
import { TokenUsage } from '../models/TokenUsage.mongoose.js';
import CreditTransaction from '../models/CreditTransaction.mongoose.js';

export const getProjectSettings = async (req: Request, res: Response) => {
  try {
    const userId = req.userId as string;
    const projectId = req.params.projectId as string;

    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    if (!mongoose.Types.ObjectId.isValid(projectId)) {
      return res.status(400).json({ error: 'Invalid project ID' });
    }

    const project = await ProjectMetadata.findById(projectId).lean();
    if (!project) return res.status(404).json({ error: 'Project not found' });

    if (project.userId !== userId) {
      const { checkProjectAccess } = await import('../utils/workspaceUtils.js');
      const { hasAccess, role } = await checkProjectAccess(project, userId);
      if (!hasAccess || role === 'viewer') {
        return res.status(403).json({ error: 'Only project owners and editors can access settings' });
      }
    }

    const ownerProfile = await Profile.findOne({ auth0Id: project.userId }).lean();
    const creatorProfileData = await Profile.findOne({ auth0Id: project.creatorId }).lean();

    let workspaceName = null;
    if (project.workspaceId) {
      const workspace = await Workspace.findById(project.workspaceId).lean();
      workspaceName = workspace?.name || null;
    }

    const aiProjectId = project.aiProjectId;

    const [costResult, debitResult] = await Promise.all([TokenUsage.aggregate([
      { $match: { projectId: aiProjectId } },
      { $group: { _id: null, totalCost: { $sum: '$cost' } } }
    ]), CreditTransaction.aggregate([
      { $match: { projectId: project._id, type: 'consume' } },
      { $group: { _id: null, debited: { $sum: { $multiply: ['$amount', -1] } } } },
    ])]);
    const apiCost = Math.round((costResult[0]?.totalCost ?? 0) * 100) / 100;
    const creditsConsumed = Number((debitResult[0]?.debited ?? 0).toFixed(5));

    res.json({
      success: true,
      data: {
        id: project._id,
        aiProjectId,
        name: project.name,
        description: project.description,
        createdAt: project.createdAt,
        workspaceId: project.workspaceId,
        workspaceName,
        isOwner: project.userId === userId,
        owner: {
          userId: project.userId,
          name: ownerProfile?.name || 'Unknown',
          email: ownerProfile?.email || '',
          avatar: ownerProfile?.avatar || '',
        },
        creator: {
          userId: project.creatorId,
          name: creatorProfileData?.name || 'Unknown',
          email: creatorProfileData?.email || '',
          avatar: creatorProfileData?.avatar || '',
        },
        publishedUrl: project.publishedUrl || null,
        publishedSubdomain: project.publishedUrl ? project.publishedSubdomain || null : null,
        isPublished: !!project.publishedUrl,
        apiCost,
        creditsConsumed,
      },
    });
  } catch (error) {
    console.error('[ProjectSettings] Error fetching project settings:', error);
    res.status(500).json({ error: 'Failed to fetch project settings' });
  }
};

export const transferProjectToWorkspace = async (req: Request, res: Response) => {
  try {
    const userId = req.userId as string;
    const projectId = req.params.projectId as string;
    const { newWorkspaceId } = req.body;

    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    if (!newWorkspaceId) return res.status(400).json({ error: 'New workspace ID is required' });

    const project = await ProjectMetadata.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    if (project.userId !== userId) {
      return res.status(403).json({ error: 'Only the project owner can transfer workspaces' });
    }

    const targetMembership = await WorkspaceMember.findOne({ workspaceId: newWorkspaceId, userId });
    if (!targetMembership) {
      return res.status(403).json({ error: 'You must be a member of the target workspace' });
    }

    const oldWorkspaceId = project.workspaceId;
    await updatePublication(project._id, { workspaceId: new mongoose.Types.ObjectId(newWorkspaceId) });

    console.log(`[ProjectSettings] Project ${projectId} transferred from workspace ${oldWorkspaceId} to ${newWorkspaceId}`);

    res.json({ success: true, message: 'Project transferred successfully' });
  } catch (error) {
    if (error instanceof PublicationLimitError) return res.status(403).json({ error: error.message, fields: { code: error.code } });
    console.error('[ProjectSettings] Error transferring project:', error);
    res.status(500).json({ error: 'Failed to transfer project' });
  }
};

export const transferProjectOwnership = async (req: Request, res: Response) => {
  try {
    const userId = req.userId as string;
    const projectId = req.params.projectId as string;
    const { newOwnerId } = req.body;

    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    if (!newOwnerId) return res.status(400).json({ error: 'New owner ID is required' });

    const project = await ProjectMetadata.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    if (project.userId !== userId) {
      return res.status(403).json({ error: 'Only the project owner can transfer ownership' });
    }

    if (newOwnerId === userId) {
      return res.status(400).json({ error: 'You are already the project owner' });
    }

    const targetProfile = await Profile.findOne({ auth0Id: newOwnerId });
    if (!targetProfile) {
      return res.status(404).json({ error: 'Target user not found' });
    }

    if (project.workspaceId) {
      const targetMembership = await WorkspaceMember.findOne({ workspaceId: project.workspaceId, userId: newOwnerId });
      if (!targetMembership) {
        return res.status(403).json({ error: 'New owner must be a member of the project workspace' });
      }
    }

    const oldOwnerId = project.userId;
    project.userId = newOwnerId;
    await project.save();

    console.log(`[ProjectSettings] Project ${projectId} ownership transferred from ${oldOwnerId} to ${newOwnerId}`);

    res.json({ success: true, message: 'Project ownership transferred successfully' });
  } catch (error) {
    console.error('[ProjectSettings] Error transferring ownership:', error);
    res.status(500).json({ error: 'Failed to transfer ownership' });
  }
};

export const getProjectCredits = async (req: Request, res: Response) => {
  try {
    const projectId = req.params.projectId as string;

    if (!mongoose.Types.ObjectId.isValid(projectId)) {
      return res.status(400).json({ error: 'Invalid project ID' });
    }

    const project = await ProjectMetadata.findById(projectId).lean();
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const [debits] = await CreditTransaction.aggregate([
      { $match: { projectId: project._id, type: 'consume' } },
      { $group: { _id: null, debited: { $sum: { $multiply: ['$amount', -1] } } } },
    ]);
    const creditsConsumed = Number((debits?.debited ?? 0).toFixed(5));

    res.json({ success: true, data: { creditsConsumed } });
  } catch (error) {
    console.error('[ProjectSettings] Error fetching credits:', error);
    res.status(500).json({ error: 'Failed to fetch credits' });
  }
};
