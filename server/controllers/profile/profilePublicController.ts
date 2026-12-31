// File: server/controllers/profile/profilePublicController.ts
import { Profile } from '../../models/Profile.mongoose.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { Session } from '../../models.js';

export const getPublicProfile = async (req: any, res: any): Promise<void> => {
  try {
    const { username } = req.params;

    if (!username) {
      res.status(400).json({ success: false, error: 'Username is required' });
      return;
    }

    const profile = await Profile.findOne({ username }).select('auth0Id name email avatar banner username bio location socials customLinks showcaseProjects profileVisibility deletedAt createdAt');

    if (!profile || profile.deletedAt) {
      res.status(404).json({ success: false, error: 'Profile not found' });
      return;
    }

    if (profile.profileVisibility === 'private') {
      const viewerAuth0Id = req.userId || req.user?.sub;
      if (profile.auth0Id !== viewerAuth0Id) {
        res.status(403).json({ success: false, error: 'Profile is private', isPrivate: true });
        return;
      }
    }

    const isOwner = (req.userId || req.user?.sub) === profile.auth0Id;
    const [publicProjectCount, ownedProjectIds] = await Promise.all([
      ProjectMetadata.countDocuments({
        userId: profile.auth0Id,
        status: 'active',
        publishVisibility: 'public',
        lastPublishedAt: { $exists: true, $ne: null },
        publishedUrl: { $exists: true, $nin: [null, ''] },
      }),
      ProjectMetadata.find({
        userId: profile.auth0Id,
        status: { $ne: 'deleted' },
      }).distinct('_id'),
    ]);

    const [activity] = ownedProjectIds.length > 0
      ? await Session.aggregate([
          { $match: { projectMetadataId: { $in: ownedProjectIds } } },
          { $unwind: '$chatHistory' },
          { $match: { 'chatHistory.role': 'human' } },
          {
            $group: {
              _id: null,
              totalEdits: { $sum: 1 },
              activeDates: {
                $addToSet: {
                  $dateToString: {
                    format: '%Y-%m-%d',
                    date: '$chatHistory.timestamp',
                    timezone: 'UTC',
                  },
                },
              },
              firstEditAt: { $min: '$chatHistory.timestamp' },
              lastEditAt: { $max: '$chatHistory.timestamp' },
            },
          },
        ])
      : [];

    const profileCreatedAt = profile.get('createdAt') as Date | undefined;
    const activityStats = {
      totalEdits: activity?.totalEdits ?? 0,
      activeDays: Array.isArray(activity?.activeDates) ? activity.activeDates.length : 0,
      firstEditAt: activity?.firstEditAt ?? profileCreatedAt ?? null,
      lastEditAt: activity?.lastEditAt ?? null,
    };

    const profileData = profile.toObject();
    // Auth0 identifiers are never public. Email is available only when the
    // authenticated owner views their own profile.
    delete (profileData as any).auth0Id;
    if (!isOwner) delete (profileData as any).email;

    res.status(200).json({
      success: true,
      data: {
        ...profileData,
        isOwner,
        publicProjectCount,
        activityStats,
      },
    });
  } catch (error) {
    console.error('Error fetching public profile:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch profile' });
  }
};

export const checkUsername = async (req: any, res: any): Promise<void> => {
  try {
    const { username } = req.query;

    if (!username || typeof username !== 'string') {
      res.status(400).json({ success: false, error: 'Username query parameter is required' });
      return;
    }

    if (username.length < 3 || username.length > 25) {
      res.status(200).json({ success: true, available: false, error: 'Username must be between 3 and 25 characters' });
      return;
    }

    if (!/^[a-zA-Z0-9_-]+$/.test(username)) {
      res.status(200).json({ success: true, available: false, error: 'Username can only contain letters, numbers, underscores, and hyphens' });
      return;
    }

    const existingProfile = await Profile.findOne({ username, deletedAt: null });
    res.status(200).json({ success: true, available: !existingProfile });
  } catch (error) {
    console.error('Error checking username:', error);
    res.status(500).json({ success: false, error: 'Failed to check username' });
  }
};
