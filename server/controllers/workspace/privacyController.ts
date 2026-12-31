import { Request, Response } from 'express';
import Workspace from '../../models/Workspace.mongoose.js';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';

export const updateWorkspacePrivacy = async (req: Request, res: Response) => {
  try {
    const userId = req.userId as string;
    const { workspaceId } = req.params;
    const {
      defaultProjectVisibility,
      allowInviteLinks,
      allowPublicPreviewLinks,
      publishAccessLevel,
      allowDataCollection,
    } = req.body;

    if (!userId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership || !['owner', 'admin'].includes(membership.role)) {
      return res.status(403).json({ error: 'Only owners and admins can update privacy settings' });
    }

    const updateData: Record<string, unknown> = {};

    if (defaultProjectVisibility !== undefined) {
      if (!['workspace', 'invited'].includes(defaultProjectVisibility)) {
        return res.status(400).json({ error: 'Invalid defaultProjectVisibility. Must be "workspace" or "invited"' });
      }
      updateData.defaultProjectVisibility = defaultProjectVisibility;
    }

    if (allowInviteLinks !== undefined) {
      if (typeof allowInviteLinks !== 'boolean') {
        return res.status(400).json({ error: 'allowInviteLinks must be a boolean' });
      }
      updateData.allowInviteLinks = allowInviteLinks;
    }

    if (allowPublicPreviewLinks !== undefined) {
      if (typeof allowPublicPreviewLinks !== 'boolean') {
        return res.status(400).json({ error: 'allowPublicPreviewLinks must be a boolean' });
      }
      updateData.allowPublicPreviewLinks = allowPublicPreviewLinks;
    }

    if (publishAccessLevel !== undefined) {
      if (!['owner', 'admin', 'editor'].includes(publishAccessLevel)) {
        return res.status(400).json({ error: 'Invalid publishAccessLevel. Must be "owner", "admin", or "editor"' });
      }
      updateData.publishAccessLevel = publishAccessLevel;
    }

    if (allowDataCollection !== undefined) {
      if (typeof allowDataCollection !== 'boolean') {
        return res.status(400).json({ error: 'allowDataCollection must be a boolean' });
      }
      updateData.allowDataCollection = allowDataCollection;
    }

    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({ error: 'No valid settings provided' });
    }

    const updatedWorkspace = await Workspace.findByIdAndUpdate(workspaceId, updateData, { new: true });
    if (!updatedWorkspace) {
      return res.status(404).json({ error: 'Workspace not found' });
    }

    res.json({
      success: true,
      message: 'Privacy settings updated successfully',
      data: {
        defaultProjectVisibility: updatedWorkspace.defaultProjectVisibility,
        allowInviteLinks: updatedWorkspace.allowInviteLinks,
        allowPublicPreviewLinks: updatedWorkspace.allowPublicPreviewLinks,
        publishAccessLevel: updatedWorkspace.publishAccessLevel,
        allowDataCollection: updatedWorkspace.allowDataCollection,
      },
    });
  } catch (error) {
    console.error('[WorkspacePrivacyController] Error updating privacy settings:', error);
    res.status(500).json({ error: 'Failed to update privacy settings' });
  }
};
