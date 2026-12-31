import { FREE_DAILY_CREDITS } from '../billing/catalog.js';
import { createStorage } from '../local/storage.js';
import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Workspace from '../models/Workspace.mongoose.js';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import WorkspaceInvite from '../models/WorkspaceInvite.mongoose.js';
import WorkspaceLinkInvite from '../models/WorkspaceLinkInvite.mongoose.js';
import { Profile } from '../models/Profile.mongoose.js';
import { Resend } from 'resend';
import crypto from 'crypto';

const storageClient = createStorage();

let resendClient: Resend | null = null;
const getResendClient = () => {
  if (!resendClient && process.env.RESEND_API_KEY) resendClient = new Resend(process.env.RESEND_API_KEY);
  return resendClient;
};

export const getUserWorkspaces = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const memberships = await WorkspaceMember.find({ userId }).populate('workspaceId').lean();

    const orphanedMemberships = memberships.filter((m: any) => m.workspaceId === null);
    if (orphanedMemberships.length > 0) {
      console.warn(`[WorkspaceController] Found ${orphanedMemberships.length} orphaned memberships for user ${userId}. Cleaning up...`);
      await WorkspaceMember.deleteMany({ _id: { $in: orphanedMemberships.map((m: any) => m._id) } });
    }

    const validMemberships = memberships.filter((m: any) => m.workspaceId !== null);
    const workspaces = await Promise.all(validMemberships.map(async (m: any) => {
      const workspace = m.workspaceId;
      return {
        id: workspace._id, name: workspace.name, handle: workspace.handle,
        avatar: workspace.avatar, creditsBalance: workspace.creditsBalance ?? FREE_DAILY_CREDITS,
        creditsConsumed: workspace.creditsConsumed ?? 0,
        creditsUsed: workspace.creditsConsumed ?? 0,
        creditLimit: workspace.creditLimit ?? null,
        allowPublicPreviewLinks: workspace.allowPublicPreviewLinks ?? true,
        publishAccessLevel: workspace.publishAccessLevel || 'admin',
        profileVisibility: workspace.profileVisibility || 'public',
        members: await WorkspaceMember.countDocuments({ workspaceId: workspace._id }), role: m.role
      };
    }));

    res.json({ success: true, data: workspaces });
  } catch (error) {
    console.error('[WorkspaceController] Error fetching workspaces:', error);
    res.status(500).json({ error: 'Failed to fetch workspaces' });
  }
};

export const createWorkspace = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { name } = req.body;
    if (!name) return res.status(400).json({ error: 'Workspace name is required' });

    const baseHandle = name.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
    const uniqueHandle = `${baseHandle}-${Math.floor(Math.random() * 10000)}`;

    const newWorkspace = await Workspace.create({ name, handle: uniqueHandle, creditsBalance: 0 });
    await WorkspaceMember.create({ workspaceId: newWorkspace._id, userId, role: 'owner' });

    res.status(201).json({ success: true, data: newWorkspace });
  } catch (error) {
    console.error('[WorkspaceController] Error creating workspace:', error);
    res.status(500).json({ error: 'Failed to create workspace' });
  }
};

export const getWorkspace = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { workspaceId } = req.params;

    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });

    const workspace = await Workspace.findById(workspaceId);
    if (!workspace) return res.status(404).json({ error: 'Workspace not found' });

    // Allow workspace members full access
    if (membership) {
      const memberCount = await WorkspaceMember.countDocuments({ workspaceId });
      res.json({
        success: true,
        data: {
          ...workspace.toObject(),
          role: membership.role,
          members: memberCount,
        },
      });
      return;
    }

    // Allow project collaborators (sharedWith) read-only access to basic info
    const ProjectMetadata = (await import('../models/ProjectMetadata.mongoose.js')).default;
    const sharedProject = await ProjectMetadata.findOne({
      workspaceId,
      'sharedWith.userId': userId,
    });

    if (sharedProject) {
      const memberCount = await WorkspaceMember.countDocuments({ workspaceId });
      res.json({
        success: true,
        data: {
          id: workspace._id,
          name: workspace.name,
          handle: workspace.handle,
          avatar: workspace.avatar,
          creditsBalance: workspace.creditsBalance ?? FREE_DAILY_CREDITS,
          creditsConsumed: workspace.creditsConsumed ?? 0,
          members: memberCount,
          isMember: false,
        },
      });
      return;
    }

    return res.status(403).json({ error: 'Not a member of this workspace' });
  } catch (error) {
    console.error('[WorkspaceController] Error fetching workspace:', error);
    res.status(500).json({ error: 'Failed to fetch workspace' });
  }
};

export const updateWorkspace = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { workspaceId } = req.params;
    const { name, handle, creditLimit } = req.body;

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership || !['owner', 'admin'].includes(membership.role)) {
      return res.status(403).json({ error: 'Only owners and admins can update workspace settings' });
    }

    const updateData: any = {};
    if (name) updateData.name = name;
    if (handle) {
      if (handle.length < 3 || handle.length > 25) {
        return res.status(400).json({ error: 'Handle must be between 3 and 25 characters' });
      }
      if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(handle)) {
        return res.status(400).json({ error: 'Handle can only contain lowercase letters, numbers, and hyphens' });
      }
      const existing = await Workspace.findOne({ handle, _id: { $ne: workspaceId } });
      if (existing) return res.status(409).json({ error: 'Handle is already taken' });
      updateData.handle = handle;
    }
    if (creditLimit !== undefined) updateData.creditLimit = creditLimit || null;

    const updatedWorkspace = await Workspace.findByIdAndUpdate(workspaceId, updateData, { new: true });
    res.json({ success: true, data: updatedWorkspace });
  } catch (error) {
    console.error('[WorkspaceController] Error updating workspace:', error);
    res.status(500).json({ error: 'Failed to update workspace' });
  }
};

export const checkHandle = async (req: Request, res: Response) => {
  try {
    const { handle } = req.query;
    if (!handle || typeof handle !== 'string') {
      return res.status(400).json({ success: false, error: 'Handle query parameter is required' });
    }

    if (handle.length < 3 || handle.length > 25) {
      return res.status(200).json({ success: true, available: false, error: 'Handle must be between 3 and 25 characters' });
    }

    if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(handle)) {
      return res.status(200).json({ success: true, available: false, error: 'Handle can only contain lowercase letters, numbers, and hyphens' });
    }

    const existingWorkspace = await Workspace.findOne({ handle });
    res.status(200).json({ success: true, available: !existingWorkspace });
  } catch (error) {
    console.error('[WorkspaceController] Error checking handle:', error);
    res.status(500).json({ success: false, error: 'Failed to check handle' });
  }
};

async function computeWorkspaceCreditsUsed(workspaceId: mongoose.Types.ObjectId): Promise<number> {
  try {
    const TokenUsage = (await import('../models/TokenUsage.mongoose.js')).TokenUsage;
    const ProjectMetadata = (await import('../models/ProjectMetadata.mongoose.js')).default;
    const projectIds = await ProjectMetadata.find({ workspaceId }).distinct('_id');
    if (projectIds.length === 0) return 0;
    const result = await TokenUsage.aggregate([
      { $match: { projectId: { $in: projectIds } } },
      { $group: { _id: null, totalCost: { $sum: '$cost' } } }
    ]);
    return result.length > 0 ? Math.round(result[0].totalCost * 100) / 100 : 0;
  } catch (err) {
    console.error('[WorkspaceController] Error computing credits:', err);
    return 0;
  }
}

export { getResendClient, storageClient };
