// File: server/controllers/profile/profileShowcaseController.ts
import mongoose from 'mongoose';
import { Profile } from '../../models/Profile.mongoose.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';

export const updateShowcase = async (req: any, res: any): Promise<void> => {
  try {
    const { profileid } = req.params;
    const { showcaseProjects } = req.body;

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

    if (!Array.isArray(showcaseProjects)) {
      res.status(400).json({ success: false, error: 'showcaseProjects must be an array' });
      return;
    }

    if (showcaseProjects.length > 24) {
      res.status(400).json({ success: false, error: 'A showcase can contain at most 24 projects' });
      return;
    }

    const projectIds = new Set<string>();
    for (const item of showcaseProjects) {
      if (!item.projectId || typeof item.projectId !== 'string' || typeof item.order !== 'number') {
        res.status(400).json({ success: false, error: 'Each item must have projectId and order' });
        return;
      }
      if (!mongoose.Types.ObjectId.isValid(item.projectId) || projectIds.has(item.projectId)) {
        res.status(400).json({ success: false, error: 'Showcase project IDs must be unique and valid' });
        return;
      }
      projectIds.add(item.projectId);
    }

    if (projectIds.size) {
      const eligibleProjects = await ProjectMetadata.countDocuments({
        _id: { $in: [...projectIds] },
        userId: profile.auth0Id,
        status: 'active',
        publishVisibility: 'public',
        lastPublishedAt: { $exists: true, $ne: null },
        publishedUrl: { $exists: true, $nin: [null, ''] },
      });
      if (eligibleProjects !== projectIds.size) {
        res.status(400).json({
          success: false,
          error: 'Only your deployed public projects can be added to the showcase',
        });
        return;
      }
    }

    profile.showcaseProjects = showcaseProjects.map((item: any, order: number) => ({
      projectId: item.projectId,
      order,
    }));
    await profile.save();

    res.status(200).json({ success: true, data: profile.showcaseProjects });
  } catch (error) {
    console.error('Error updating showcase:', error);
    res.status(500).json({ success: false, error: 'Failed to update showcase' });
  }
};

export const uploadBanner = async (req: any, res: any): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: 'No file uploaded' });
      return;
    }

    const bannerUrl = `uploads/banners/${req.file.filename}`;
    res.status(200).json({ success: true, bannerUrl });
  } catch (error) {
    console.error('Error uploading banner:', error);
    res.status(500).json({ success: false, error: 'Failed to upload banner' });
  }
};

export const updateSocials = async (req: any, res: any): Promise<void> => {
  try {
    const { profileid } = req.params;
    const { socials, customLinks } = req.body;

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

    const updateData: any = {};
    if (socials !== undefined) {
      if (!socials || typeof socials !== 'object' || Array.isArray(socials)) {
        res.status(400).json({ success: false, error: 'socials must be an object' });
        return;
      }
      const allowedSocials = ['github', 'x', 'linkedin', 'instagram', 'youtube'];
      updateData.socials = Object.fromEntries(
        allowedSocials
          .filter((key) => typeof socials[key] === 'string' && /^https?:\/\//i.test(socials[key].trim()))
          .map((key) => [key, socials[key].trim()])
      );
    }
    if (customLinks !== undefined) {
      if (!Array.isArray(customLinks)) {
        res.status(400).json({ success: false, error: 'customLinks must be an array' });
        return;
      }
      if (customLinks.length > 8 || customLinks.some((link: any) =>
        !link || typeof link.label !== 'string' || !link.label.trim() ||
        typeof link.url !== 'string' || !/^https?:\/\//i.test(link.url.trim())
      )) {
        res.status(400).json({
          success: false,
          error: 'Custom links require a label and an http(s) URL; up to 8 links are allowed',
        });
        return;
      }
      updateData.customLinks = customLinks.map((link: any) => ({
        label: link.label.trim().slice(0, 40),
        url: link.url.trim(),
      }));
    }

    const updatedProfile = await Profile.findByIdAndUpdate(profileid, updateData, { new: true });
    res.status(200).json({ success: true, data: updatedProfile });
  } catch (error) {
    console.error('Error updating socials:', error);
    res.status(500).json({ success: false, error: 'Failed to update socials' });
  }
};
