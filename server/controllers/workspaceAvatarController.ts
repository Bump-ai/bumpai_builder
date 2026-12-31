import { Request, Response } from 'express';
import Workspace from '../models/Workspace.mongoose.js';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import { storageClient } from './workspaceController.js';
import sharp from 'sharp';
import { getProjectsBucketName } from '../utils/runtimeStorageConfig.js';

const getBucketName = () => {
  return getProjectsBucketName();
};

export const uploadWorkspaceAvatar = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { workspaceId } = req.params;

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership || !['owner', 'admin'].includes(membership.role)) {
      return res.status(403).json({ error: 'Only owners and admins can change workspace avatar' });
    }

    const workspace = await Workspace.findById(workspaceId);
    if (!workspace) return res.status(404).json({ error: 'Workspace not found' });
    if (!req.file) return res.status(400).json({ error: 'No workspace image was uploaded' });

    const bucket = storageClient.bucket(getBucketName());

    if (workspace.avatar) {
      try {
        const oldPath = workspace.avatar.replace(/^https:\/\/storage\.googleapis\.com\/[^\/]+\//, '');
        const oldFile = bucket.file(oldPath);
        const [exists] = await oldFile.exists();
        if (exists) await oldFile.delete();
      } catch (err) {
        console.warn('[WorkspaceController] Failed to delete old avatar:', err);
      }
    }

    const avatarFileName = `workspaces/${workspaceId}/avatar.jpg`;
    const avatarFile = bucket.file(avatarFileName);
    const processedImage = await sharp(req.file.buffer)
      .rotate()
      .resize(800, 800, { fit: 'cover', position: 'attention' })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer();
    await avatarFile.save(processedImage, {
      metadata: {
        contentType: 'image/jpeg',
        cacheControl: 'public, max-age=31536000',
      },
      resumable: false,
    });

    const avatarUrl = `/api/workspaces/${workspaceId}/avatar`;
    workspace.avatar = avatarUrl;
    await workspace.save();

    console.log(`[WorkspaceController] Avatar updated for workspace ${workspaceId}: ${avatarUrl}`);
    res.json({ success: true, avatarUrl });
  } catch (error) {
    console.error('[WorkspaceController] Error uploading workspace avatar:', error);
    res.status(500).json({ error: 'Failed to upload workspace avatar' });
  }
};

export const serveWorkspaceAvatar = async (req: Request, res: Response) => {
  try {
    const { workspaceId } = req.params;
    const bucket = storageClient.bucket(getBucketName());
    const fileName = `workspaces/${workspaceId}/avatar.jpg`;
    const file = bucket.file(fileName);

    const [exists] = await file.exists();
    if (!exists) {
      return res.status(404).json({ error: 'Avatar not found' });
    }

    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');

    file.createReadStream()
      .on('error', () => {
        if (!res.headersSent) res.status(500).json({ error: 'Failed to stream avatar' });
      })
      .pipe(res);
  } catch (error) {
    console.error('[WorkspaceController] Error serving workspace avatar:', error);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to serve avatar' });
  }
};

export const uploadWorkspaceBanner = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { workspaceId } = req.params;

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership || !['owner', 'admin'].includes(membership.role)) {
      return res.status(403).json({ error: 'Only owners and admins can change workspace banner' });
    }

    const workspace = await Workspace.findById(workspaceId);
    if (!workspace) return res.status(404).json({ error: 'Workspace not found' });
    if (!req.file) return res.status(400).json({ error: 'No workspace image was uploaded' });

    const bucket = storageClient.bucket(getBucketName());

    if (workspace.banner) {
      try {
        const oldPath = workspace.banner.replace(/^https:\/\/storage\.googleapis\.com\/[^\/]+\//, '');
        const oldFile = bucket.file(oldPath);
        const [exists] = await oldFile.exists();
        if (exists) await oldFile.delete();
      } catch (err) {
        console.warn('[WorkspaceController] Failed to delete old banner:', err);
      }
    }

    const bannerFileName = `workspaces/${workspaceId}/banner.jpg`;
    const bannerFile = bucket.file(bannerFileName);
    const processedImage = await sharp(req.file.buffer)
      .rotate()
      .resize(1920, 480, { fit: 'cover', position: 'attention' })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer();
    await bannerFile.save(processedImage, {
      metadata: {
        contentType: 'image/jpeg',
        cacheControl: 'public, max-age=31536000',
      },
      resumable: false,
    });

    const bannerUrl = `/api/workspaces/${workspaceId}/banner`;
    workspace.banner = bannerUrl;
    await workspace.save();

    console.log(`[WorkspaceController] Banner updated for workspace ${workspaceId}: ${bannerUrl}`);
    res.json({ success: true, bannerUrl });
  } catch (error) {
    console.error('[WorkspaceController] Error uploading workspace banner:', error);
    res.status(500).json({ error: 'Failed to upload workspace banner' });
  }
};

export const serveWorkspaceBanner = async (req: Request, res: Response) => {
  try {
    const { workspaceId } = req.params;
    const bucket = storageClient.bucket(getBucketName());
    const fileName = `workspaces/${workspaceId}/banner.jpg`;
    const file = bucket.file(fileName);

    const [exists] = await file.exists();
    if (!exists) {
      return res.status(404).json({ error: 'Banner not found' });
    }

    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');

    file.createReadStream()
      .on('error', () => {
        if (!res.headersSent) res.status(500).json({ error: 'Failed to stream banner' });
      })
      .pipe(res);
  } catch (error) {
    console.error('[WorkspaceController] Error serving workspace banner:', error);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to serve banner' });
  }
};

export const deleteWorkspaceAvatar = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { workspaceId } = req.params;

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership || !['owner', 'admin'].includes(membership.role)) {
      return res.status(403).json({ error: 'Only owners and admins can delete workspace avatar' });
    }

    const workspace = await Workspace.findById(workspaceId);
    if (!workspace) return res.status(404).json({ error: 'Workspace not found' });

    if (workspace.avatar) {
      const bucket = storageClient.bucket(getBucketName());
      try {
        const oldPath = workspace.avatar.replace(/^https:\/\/storage\.googleapis\.com\/[^\/]+\//, '');
        const oldFile = bucket.file(oldPath);
        const [exists] = await oldFile.exists();
        if (exists) await oldFile.delete();
      } catch (err) {
        console.warn('[WorkspaceController] Failed to delete old avatar:', err);
      }
    }

    workspace.avatar = null;
    await workspace.save();
    res.json({ success: true });
  } catch (error) {
    console.error('[WorkspaceController] Error deleting workspace avatar:', error);
    res.status(500).json({ error: 'Failed to delete workspace avatar' });
  }
};

export const deleteWorkspaceBanner = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { workspaceId } = req.params;

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership || !['owner', 'admin'].includes(membership.role)) {
      return res.status(403).json({ error: 'Only owners and admins can delete workspace banner' });
    }

    const workspace = await Workspace.findById(workspaceId);
    if (!workspace) return res.status(404).json({ error: 'Workspace not found' });

    if (workspace.banner) {
      const bucket = storageClient.bucket(getBucketName());
      try {
        const oldPath = workspace.banner.replace(/^https:\/\/storage\.googleapis\.com\/[^\/]+\//, '');
        const oldFile = bucket.file(oldPath);
        const [exists] = await oldFile.exists();
        if (exists) await oldFile.delete();
      } catch (err) {
        console.warn('[WorkspaceController] Failed to delete old banner:', err);
      }
    }

    workspace.banner = null;
    await workspace.save();
    res.json({ success: true });
  } catch (error) {
    console.error('[WorkspaceController] Error deleting workspace banner:', error);
    res.status(500).json({ error: 'Failed to delete workspace banner' });
  }
};
