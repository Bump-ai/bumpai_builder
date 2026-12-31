import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Folder from '../models/Folder.mongoose.js';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';

export const createFolder = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId;
    const { workspaceId } = req.params;
    const { name, visibility } = req.body;

    if (!mongoose.isValidObjectId(workspaceId)) {
      return res.status(400).json({ error: 'Invalid workspace ID' });
    }
    if (typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 100) {
      return res.status(400).json({ error: 'Folder name must be between 1 and 100 characters' });
    }

    // Verify membership
    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership || membership.role === 'viewer') {
      return res.status(403).json({ error: 'Editor access is required' });
    }

    const folder = await Folder.create({
      workspaceId,
      name: name.trim(),
      visibility: visibility === 'personal' ? 'personal' : 'workspace',
      createdBy: userId
    });

    res.status(201).json({ success: true, data: folder });
  } catch (error) {
    console.error('[FolderController] Error creating folder:', error);
    res.status(500).json({ error: 'Failed to create folder' });
  }
};

export const getWorkspaceFolders = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId;
    const { workspaceId } = req.params;

    // Verify membership
    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Filter: show workspace folders + personal folders owned by this user
    const folders = await Folder.find({
      workspaceId,
      $or: [
        { visibility: 'workspace' },
        { visibility: 'personal', createdBy: userId }
      ]
    }).sort({ createdAt: -1 });

    // Count projects in each folder
    const foldersWithCounts = await Promise.all(
      folders.map(async (folder) => {
        const count = await ProjectMetadata.countDocuments({ folderId: folder._id, status: { $in: ['active', 'creating'] } });
        return { ...folder.toObject(), projectCount: count };
      })
    );

    res.json({ success: true, data: foldersWithCounts });
  } catch (error) {
    console.error('[FolderController] Error fetching folders:', error);
    res.status(500).json({ error: 'Failed to fetch folders' });
  }
};

export const deleteFolder = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId;
    const { workspaceId, folderId } = req.params;

    // Verify membership
    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership || membership.role === 'viewer') {
      return res.status(403).json({ error: 'Editor access is required' });
    }

    const folder = await Folder.findOne({ _id: folderId, workspaceId });
    if (!folder) {
      return res.status(404).json({ error: 'Folder not found' });
    }

    // Personal folders can only be deleted by their creator
    if (folder.visibility === 'personal' && folder.createdBy !== userId) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // First, unassign all projects from this folder
    await ProjectMetadata.updateMany(
      { folderId },
      { $unset: { folderId: "" } }
    );

    // Delete the folder
    await Folder.findByIdAndDelete(folderId);

    res.json({ success: true, message: 'Folder deleted successfully' });
  } catch (error) {
    console.error('[FolderController] Error deleting folder:', error);
    res.status(500).json({ error: 'Failed to delete folder' });
  }
};

export const moveProjectToFolder = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId;
    const { projectId } = req.params;
    const { folderId } = req.body;

    if (folderId !== null && typeof folderId !== 'string') {
      return res.status(400).json({ error: 'folderId must be a folder ID or null' });
    }
    if (typeof folderId === 'string' && !mongoose.Types.ObjectId.isValid(folderId)) {
      return res.status(400).json({ error: 'Invalid folder ID' });
    }

    // validateProjectOwnership already resolves either the metadata ID or the
    // AI project ID. Reuse it so both accepted route identifiers behave alike.
    // @ts-ignore
    const project = req.project || await ProjectMetadata.findById(projectId);
    if (!project) {
      return res.status(404).json({ error: 'Project not found' });
    }

    // Verify ownership or workspace membership
    if (project.workspaceId) {
      const membership = await WorkspaceMember.findOne({ workspaceId: project.workspaceId, userId });
      if (!membership) {
        return res.status(403).json({ error: 'Access denied' });
      }
    } else if (String(project.userId) !== userId) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // If folderId provided, verify folder exists and belongs to same workspace
    if (folderId) {
      if (!project.workspaceId) {
        return res.status(400).json({ error: 'Projects without a workspace cannot be moved into folders' });
      }
      const folder = await Folder.findOne({ _id: folderId, workspaceId: project.workspaceId });
      if (!folder) {
        return res.status(404).json({ error: 'Folder not found or does not belong to this workspace' });
      }
      // Personal folders can only receive projects from their creator
      if (folder.visibility === 'personal' && folder.createdBy !== userId) {
        return res.status(403).json({ error: 'Cannot move projects into a personal folder you do not own' });
      }
      await ProjectMetadata.findByIdAndUpdate(project._id, { $set: { folderId } });
    } else {
      // Remove from folder
      await ProjectMetadata.findByIdAndUpdate(project._id, { $unset: { folderId: "" } });
    }

    res.json({ success: true, message: folderId ? 'Project moved to folder' : 'Project removed from folder' });
  } catch (error) {
    console.error('[FolderController] Error moving project:', error);
    res.status(500).json({ error: 'Failed to move project' });
  }
};

export const getUserFolders = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId;
    const { workspaceId } = req.query;

    let query: any = {
      $or: [
        { visibility: 'workspace' },
        { visibility: 'personal', createdBy: userId }
      ]
    };
    if (workspaceId) {
      if (typeof workspaceId !== 'string' || !mongoose.isValidObjectId(workspaceId)) {
        return res.status(400).json({ error: 'Invalid workspace ID' });
      }
      const membership = await WorkspaceMember.exists({ workspaceId, userId });
      if (!membership) return res.status(403).json({ error: 'Access denied' });
      query.workspaceId = workspaceId;
    } else {
      const memberships = await WorkspaceMember.find({ userId });
      const workspaceIds = memberships.map(m => m.workspaceId);
      query.workspaceId = { $in: workspaceIds };
    }

    const folders = await Folder.find(query).sort({ createdAt: -1 });

    const foldersWithCounts = await Promise.all(
      folders.map(async (folder) => {
        const count = await ProjectMetadata.countDocuments({ folderId: folder._id, status: { $in: ['active', 'creating'] } });
        return { ...folder.toObject(), projectCount: count };
      })
    );

    res.json({ success: true, data: foldersWithCounts });
  } catch (error) {
    console.error('[FolderController] Error fetching user folders:', error);
    res.status(500).json({ error: 'Failed to fetch folders' });
  }
};

export const renameFolder = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId;
    const { workspaceId, folderId } = req.params;
    const { name } = req.body;

    if (typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 100) {
      return res.status(400).json({ error: 'Folder name must be between 1 and 100 characters' });
    }

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership || membership.role === 'viewer') {
      return res.status(403).json({ error: 'Editor access is required' });
    }

    const folder = await Folder.findOne({ _id: folderId, workspaceId });
    if (!folder) {
      return res.status(404).json({ error: 'Folder not found' });
    }

    // Personal folders can only be renamed by their creator
    if (folder.visibility === 'personal' && folder.createdBy !== userId) {
      return res.status(403).json({ error: 'Access denied' });
    }

    folder.name = name.trim();
    await folder.save();

    res.json({ success: true, data: folder });
  } catch (error) {
    console.error('[FolderController] Error renaming folder:', error);
    res.status(500).json({ error: 'Failed to rename folder' });
  }
};

export const updateFolderVisibility = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId;
    const { workspaceId, folderId } = req.params;
    const { visibility } = req.body;

    if (!visibility || !['workspace', 'personal'].includes(visibility)) {
      return res.status(400).json({ error: 'Visibility must be "workspace" or "personal"' });
    }

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership || membership.role === 'viewer') {
      return res.status(403).json({ error: 'Editor access is required' });
    }

    const folder = await Folder.findOne({ _id: folderId, workspaceId });
    if (!folder) {
      return res.status(404).json({ error: 'Folder not found' });
    }

    // Only the creator can change visibility
    if (folder.createdBy !== userId) {
      return res.status(403).json({ error: 'Only the folder creator can change visibility' });
    }

    folder.visibility = visibility;
    await folder.save();

    res.json({ success: true, data: folder });
  } catch (error) {
    console.error('[FolderController] Error updating folder visibility:', error);
    res.status(500).json({ error: 'Failed to update folder visibility' });
  }
};
