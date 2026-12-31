// File: server/controllers/profile/profileProjectController.ts
import mongoose from 'mongoose';
import { Profile } from '../../models/Profile.mongoose.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';

export const getAllProjects = async (req: any, res: any): Promise<void> => {
  try {
    const { profileid } = req.params;

    if (!profileid) {
      res.status(400).json({ success: false, error: 'Profile ID is required' });
      return;
    }

    if (!mongoose.Types.ObjectId.isValid(profileid)) {
      res.status(400).json({ success: false, error: 'Invalid profile ID format' });
      return;
    }

    const profile = await Profile.findById(profileid);
    if (!profile) {
      res.status(404).json({ success: false, error: 'Profile not found' });
      return;
    }

    const userId = req.userId || req.user?.sub;
    if (userId !== profile.auth0Id) {
      res.status(403).json({ success: false, error: 'Not authorized' });
      return;
    }

    console.log(`[getAllProjects] Fetching projects for userId: ${userId}`);
    const projects = await ProjectMetadata.find({
      userId: userId,
      status: 'active',
    }).select('name aiProjectId screenshotUrl createdAt updatedAt lastPublishedAt publishedUrl publishedSubdomain customDomain customDomainStatus publishVisibility');
    console.log(`[getAllProjects] Found ${projects.length} projects`);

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
    console.error('Error fetching all projects:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch projects' });
  }
};

export const getPublishedProjects = async (req: any, res: any): Promise<void> => {
  try {
    const { profileid } = req.params;

    if (!profileid) {
      res.status(400).json({ success: false, error: 'Profile ID is required' });
      return;
    }

    if (!mongoose.Types.ObjectId.isValid(profileid)) {
      res.status(400).json({ success: false, error: 'Invalid profile ID format' });
      return;
    }

    const profile = await Profile.findById(profileid);
    if (!profile) {
      res.status(404).json({ success: false, error: 'Profile not found' });
      return;
    }

    const userId = req.userId || req.user?.sub;
    if (userId !== profile.auth0Id) {
      res.status(403).json({ success: false, error: 'Not authorized' });
      return;
    }

    const projects = await ProjectMetadata.find({
      userId: profile.auth0Id,
      publishVisibility: 'public',
      status: 'active',
      lastPublishedAt: { $exists: true, $ne: null },
    }).select('name aiProjectId screenshotUrl createdAt updatedAt lastPublishedAt publishedUrl publishedSubdomain customDomain customDomainStatus');

    const formattedProjects = projects.map(p => {
      const expectedUrl = typeof p.publishedUrl === 'string' ? p.publishedUrl : '';
      const liveUrl = p.customDomain && p.customDomainStatus === 'active'
        ? `https://${p.customDomain}`
        : expectedUrl;

      return {
        id: p._id.toString(),
        aiProjectId: p.aiProjectId.toString(),
        name: p.name,
        screenshotUrl: `/api/projects/screenshot/${p.aiProjectId}`,
        liveUrl,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        lastPublishedAt: p.lastPublishedAt,
      };
    });

    res.status(200).json({ success: true, data: formattedProjects });
  } catch (error) {
    console.error('Error fetching published projects:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch published projects' });
  }
};

export const getShowcaseProjects = async (req: any, res: any): Promise<void> => {
  try {
    const { username } = req.params;

    if (!username) {
      res.status(400).json({ success: false, error: 'Username is required' });
      return;
    }

    const profile = await Profile.findOne({ username }).select('showcaseProjects auth0Id profileVisibility deletedAt');
    if (!profile || profile.deletedAt) {
      res.status(404).json({ success: false, error: 'Profile not found' });
      return;
    }

    const viewerAuth0Id = req.userId || req.user?.sub;
    if (profile.profileVisibility === 'private' && viewerAuth0Id !== profile.auth0Id) {
      res.status(403).json({ success: false, error: 'Profile is private', isPrivate: true });
      return;
    }

    if (!profile.showcaseProjects || profile.showcaseProjects.length === 0) {
      res.status(200).json({ success: true, data: [] });
      return;
    }

    const projectIds = profile.showcaseProjects.map(s => s.projectId);
    const projects = await ProjectMetadata.find({
      _id: { $in: projectIds },
      userId: profile.auth0Id,
      publishVisibility: 'public',
      status: 'active',
      lastPublishedAt: { $exists: true, $ne: null },
      publishedUrl: { $exists: true, $nin: [null, ''] },
    }).select('name aiProjectId screenshotUrl createdAt updatedAt lastPublishedAt publishedUrl publishedSubdomain customDomain customDomainStatus');

    const projectMap = new Map();
    projects.forEach(p => projectMap.set(p._id.toString(), p));

    const sortedShowcase = [...profile.showcaseProjects].sort((a, b) => a.order - b.order);

    const formattedProjects = sortedShowcase
      .map(s => {
        const p = projectMap.get(s.projectId);
        if (!p) return null;

        const expectedUrl = typeof p.publishedUrl === 'string' ? p.publishedUrl : '';
        const liveUrl = p.customDomain && p.customDomainStatus === 'active'
          ? `https://${p.customDomain}`
          : expectedUrl;

        return {
          id: p._id.toString(),
          aiProjectId: p.aiProjectId.toString(),
          name: p.name,
          screenshotUrl: `/api/projects/screenshot/${p.aiProjectId}`,
          liveUrl,
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
          lastPublishedAt: p.lastPublishedAt,
        };
      })
      .filter(Boolean);

    res.status(200).json({ success: true, data: formattedProjects });
  } catch (error) {
    console.error('Error fetching showcase projects:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch showcase projects' });
  }
};
