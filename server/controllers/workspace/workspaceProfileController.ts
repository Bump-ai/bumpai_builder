// File: server/controllers/workspace/workspaceProfileController.ts
import mongoose from 'mongoose';
import Workspace from '../../models/Workspace.mongoose.js';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';

export const updateWorkspaceProfile = async (req: any, res: any): Promise<void> => {
  try {
    const userId = req.userId;
    const { workspaceId } = req.params;
    const { bio, location, banner, profileVisibility } = req.body;

    if (!userId) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership || !['owner', 'admin'].includes(membership.role)) {
      res.status(403).json({ error: 'Only owners and admins can update workspace profile' });
      return;
    }

    const updateData: any = {};
    if (bio !== undefined) updateData.bio = bio || null;
    if (location !== undefined) updateData.location = location || null;
    if (banner !== undefined) updateData.banner = banner || null;
    if (profileVisibility !== undefined) updateData.profileVisibility = profileVisibility;

    const updatedWorkspace = await Workspace.findByIdAndUpdate(workspaceId, updateData, { new: true });
    res.json({ success: true, data: updatedWorkspace });
  } catch (error) {
    console.error('[WorkspaceProfileController] Error updating workspace profile:', error);
    res.status(500).json({ error: 'Failed to update workspace profile' });
  }
};

export const updateWorkspaceSocials = async (req: any, res: any): Promise<void> => {
  try {
    const userId = req.userId;
    const { workspaceId } = req.params;
    const { socials, customLinks } = req.body;

    if (!userId) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership || !['owner', 'admin'].includes(membership.role)) {
      res.status(403).json({ error: 'Only owners and admins can update workspace socials' });
      return;
    }

    const updateData: any = {};
    if (socials !== undefined) {
      if (!socials || typeof socials !== 'object' || Array.isArray(socials)) {
        res.status(400).json({ error: 'socials must be an object' });
        return;
      }
      const allowedSocials = ['github', 'x', 'linkedin', 'instagram', 'youtube'];
      updateData.socials = Object.fromEntries(
        allowedSocials
          .filter((key) => typeof socials[key] === 'string' && /^https?:\/\//i.test(socials[key].trim()))
          .map((key) => [key, socials[key].trim().slice(0, 2048)])
      );
    }
    if (customLinks !== undefined) {
      if (!Array.isArray(customLinks) || customLinks.length > 8 || customLinks.some((link: any) =>
        !link || typeof link.label !== 'string' || !link.label.trim() ||
        typeof link.url !== 'string' || !/^https?:\/\//i.test(link.url.trim())
      )) {
        res.status(400).json({ error: 'Custom links require a label and an http(s) URL; up to 8 links are allowed' });
        return;
      }
      updateData.customLinks = customLinks.map((link: any) => ({
        label: link.label.trim().slice(0, 40),
        url: link.url.trim().slice(0, 2048),
      }));
    }

    const updatedWorkspace = await Workspace.findByIdAndUpdate(workspaceId, updateData, { new: true });
    res.json({ success: true, data: updatedWorkspace });
  } catch (error) {
    console.error('[WorkspaceProfileController] Error updating workspace socials:', error);
    res.status(500).json({ error: 'Failed to update workspace socials' });
  }
};

export const updateWorkspaceShowcase = async (req: any, res: any): Promise<void> => {
  try {
    const userId = req.userId;
    const { workspaceId } = req.params;
    const { showcaseProjects } = req.body;

    if (!userId) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership || !['owner', 'admin'].includes(membership.role)) {
      res.status(403).json({ error: 'Only owners and admins can update workspace showcase' });
      return;
    }

    if (!Array.isArray(showcaseProjects) || showcaseProjects.length > 24) {
      res.status(400).json({ error: 'showcaseProjects must be an array with at most 24 items' });
      return;
    }
    const projectIds = showcaseProjects.map((item: any) => item?.projectId);
    if (
      projectIds.some((id: unknown) => typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id as string)) ||
      new Set(projectIds).size !== projectIds.length
    ) {
      res.status(400).json({ error: 'Showcase project IDs must be unique and valid' });
      return;
    }
    const eligibleCount = await ProjectMetadata.countDocuments({
      _id: { $in: projectIds },
      workspaceId,
      status: 'active',
      publishVisibility: 'public',
      lastPublishedAt: { $exists: true, $ne: null },
      publishedUrl: { $exists: true, $nin: [null, ''] },
    });
    if (eligibleCount !== projectIds.length) {
      res.status(400).json({ error: 'Only deployed public workspace projects can be showcased' });
      return;
    }

    const updatedWorkspace = await Workspace.findByIdAndUpdate(
      workspaceId,
      { $set: { showcaseProjects: projectIds.map((projectId: string, order: number) => ({ projectId, order })) } },
      { new: true }
    );
    res.json({ success: true, data: updatedWorkspace });
  } catch (error) {
    console.error('[WorkspaceProfileController] Error updating workspace showcase:', error);
    res.status(500).json({ error: 'Failed to update workspace showcase' });
  }
};

export const getWorkspaceProjects = async (req: any, res: any): Promise<void> => {
  try {
    const { workspaceId } = req.params;
    const userId = req.userId || req.user?.sub;

    if (!userId) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership) {
      res.status(403).json({ success: false, error: 'Not a member of this workspace' });
      return;
    }

    const projects = await ProjectMetadata.find({
      workspaceId,
      status: 'active',
      $or: [
        { visibility: { $ne: 'invited' } },
        { userId },
        { 'sharedWith.userId': userId },
      ],
    }).select('name aiProjectId screenshotUrl createdAt updatedAt lastPublishedAt publishedUrl publishedSubdomain customDomain customDomainStatus publishVisibility');

    const formattedProjects = projects.map(p => {
      const isPublished = p.lastPublishedAt != null && Boolean(p.publishedUrl);
      const expectedUrl = isPublished && typeof p.publishedUrl === 'string' ? p.publishedUrl : '';
      const liveUrl = isPublished && p.customDomain && p.customDomainStatus === 'active'
        ? `https://${p.customDomain}`
        : expectedUrl;

      const visibility = p.publishVisibility || 'public';

      return {
        id: p._id.toString(),
        aiProjectId: p.aiProjectId.toString(),
        name: p.name,
        screenshotUrl: `/api/projects/screenshot/${p.aiProjectId}`,
        liveUrl,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        lastPublishedAt: p.lastPublishedAt,
        publishVisibility: visibility,
        isPublished,
      };
    });

    res.status(200).json({ success: true, data: formattedProjects });
  } catch (error) {
    console.error('[WorkspaceProfileController] Error fetching workspace projects:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch projects' });
  }
};
