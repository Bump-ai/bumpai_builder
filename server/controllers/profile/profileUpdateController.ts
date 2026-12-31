// File: server/controllers/profile/profileUpdateController.ts
import mongoose from 'mongoose';
import { Profile } from '../../models/Profile.mongoose.js';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { UpdateProfileRequest, deleteOldAvatarFile } from './profileHelpers.js';

export const updateProfile = async (req: any, res: any): Promise<void> => {
  try {
    const { profileid } = req.params;
    const { name, avatar, banner, phonenumber, username, profileVisibility, bio, location }: UpdateProfileRequest = req.body;

    if (!profileid) {
      res.status(400).json({ success: false, error: 'Profile ID is required' });
      return;
    }

    if (!mongoose.Types.ObjectId.isValid(profileid)) {
      res.status(400).json({ success: false, error: 'Invalid profile ID format' });
      return;
    }

    if (name === undefined && avatar === undefined && banner === undefined && phonenumber === undefined && username === undefined && profileVisibility === undefined && bio === undefined && location === undefined) {
      res.status(400).json({ success: false, error: 'At least one field must be provided for update' });
      return;
    }

    if (name !== undefined && (!name || name.trim().length === 0)) {
      res.status(400).json({ success: false, error: 'Name cannot be empty' });
      return;
    }

    if (username !== undefined && username.trim().length === 0) {
      res.status(400).json({ success: false, error: 'Username cannot be empty' });
      return;
    }

    if (username !== undefined && (username.length < 3 || username.length > 25)) {
      res.status(400).json({ success: false, error: 'Username must be between 3 and 25 characters' });
      return;
    }

    if (username !== undefined && !/^[a-zA-Z0-9_-]+$/.test(username)) {
      res.status(400).json({ success: false, error: 'Username can only contain letters, numbers, underscores, and hyphens' });
      return;
    }

    const existingProfile = await Profile.findById(profileid);
    if (!existingProfile) {
      res.status(404).json({ success: false, error: 'Profile not found' });
      return;
    }

    const userId = req.userId || req.user?.sub;
    if (!userId || existingProfile.auth0Id !== userId) {
      res.status(403).json({ success: false, error: 'Not authorized' });
      return;
    }

    if (profileVisibility !== undefined && !['public', 'private'].includes(profileVisibility)) {
      res.status(400).json({ success: false, error: 'Invalid profile visibility' });
      return;
    }

    if (bio !== undefined && bio && bio.trim().length > 500) {
      res.status(400).json({ success: false, error: 'Bio must be 500 characters or fewer' });
      return;
    }

    if (location !== undefined && location && location.trim().length > 100) {
      res.status(400).json({ success: false, error: 'Location must be 100 characters or fewer' });
      return;
    }

    if (username !== undefined && username !== existingProfile.username) {
      const usernameExists = await Profile.findOne({ username, _id: { $ne: profileid } });
      if (usernameExists) {
        res.status(409).json({ success: false, error: 'Username is already taken' });
        return;
      }
    }

    const updateData: any = {};
    if (name !== undefined) updateData.name = name.trim();
    if (avatar !== undefined) {
      if (existingProfile.avatar && existingProfile.avatar !== avatar) {
        deleteOldAvatarFile(existingProfile.avatar);
      }
      updateData.avatar = avatar;
    }
    if (banner !== undefined) updateData.banner = banner;
    if (phonenumber !== undefined) updateData.phoneNumber = phonenumber.trim();
    if (username !== undefined) updateData.username = username.trim();
    if (profileVisibility !== undefined) updateData.profileVisibility = profileVisibility;
    if (bio !== undefined) updateData.bio = bio ? bio.trim() : null;
    if (location !== undefined) updateData.location = location ? location.trim() : null;

    const updatedProfile = await Profile.findByIdAndUpdate(profileid, updateData, { new: true });
    if (!updatedProfile) {
      res.status(500).json({ success: false, error: 'Failed to update profile' });
      return;
    }

    res.status(200).json({ success: true, data: updatedProfile, message: 'Profile updated successfully' });
  } catch (error) {
    console.error('Error updating profile:', error);
    res.status(500).json({ success: false, error: 'Failed to update profile' });
  }
};

export const deleteProfile = async (req: any, res: any): Promise<void> => {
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

    const existingProfile = await Profile.findById(profileid);
    if (!existingProfile) {
      res.status(404).json({ success: false, error: 'Profile not found' });
      return;
    }

    const userId = req.userId || req.user?.sub;
    if (!userId || existingProfile.auth0Id !== userId) {
      res.status(403).json({ success: false, error: 'Not authorized' });
      return;
    }

    if (existingProfile.avatar) {
      deleteOldAvatarFile(existingProfile.avatar);
    }

    const deleted = await Profile.findByIdAndDelete(profileid);
    if (!deleted) {
      res.status(500).json({ success: false, error: 'Failed to delete profile' });
      return;
    }

    res.status(200).json({ success: true, message: 'Profile deleted successfully' });
  } catch (error) {
    console.error('Error deleting profile:', error);
    res.status(500).json({ success: false, error: 'Failed to delete profile' });
  }
};

export const updatePhoneNumber = async (req: any, res: any): Promise<void> => {
  try {
    const { profileid } = req.params;
    const { phonenumber } = req.body;

    if (!profileid) {
      res.status(400).json({ success: false, error: 'Profile ID is required' });
      return;
    }

    if (!mongoose.Types.ObjectId.isValid(profileid)) {
      res.status(400).json({ success: false, error: 'Invalid profile ID format' });
      return;
    }

    if (phonenumber === undefined) {
      res.status(400).json({ success: false, error: 'Phone number is required' });
      return;
    }

    if (phonenumber && phonenumber.trim().length === 0) {
      res.status(400).json({ success: false, error: 'Phone number cannot be empty' });
      return;
    }

    const existingProfile = await Profile.findById(profileid);
    if (!existingProfile) {
      res.status(404).json({ success: false, error: 'Profile not found' });
      return;
    }

    const userId = req.userId || req.user?.sub;
    if (!userId || existingProfile.auth0Id !== userId) {
      res.status(403).json({ success: false, error: 'Not authorized' });
      return;
    }

    if (phonenumber) {
      const existingPhoneProfile = await Profile.findOne({ phoneNumber: phonenumber });
      if (existingPhoneProfile && existingPhoneProfile._id.toString() !== profileid) {
        res.status(409).json({ success: false, error: 'Phone number is already in use by another profile' });
        return;
      }
    }

    const updatedProfile = await Profile.findByIdAndUpdate(
      profileid,
      { phoneNumber: phonenumber ? phonenumber.trim() : null },
      { new: true }
    );

    if (!updatedProfile) {
      res.status(500).json({ success: false, error: 'Failed to update phone number' });
      return;
    }

    res.status(200).json({
      success: true,
      data: { profileid: updatedProfile._id, phonenumber: updatedProfile.phoneNumber },
      message: 'Phone number updated successfully',
    });
  } catch (error) {
    console.error('Error updating phone number:', error);
    res.status(500).json({ success: false, error: 'Failed to update phone number' });
  }
};

export const deleteAccount = async (req: any, res: any): Promise<void> => {
  const session = await mongoose.startSession();
  session.startTransaction();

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

    const existingProfile = await Profile.findById(profileid).session(session);
    if (!existingProfile) {
      res.status(404).json({ success: false, error: 'Profile not found' });
      return;
    }

    if (existingProfile.deletedAt) {
      res.status(400).json({ success: false, error: 'Account is already deleted' });
      return;
    }

    const auth0Id = existingProfile.auth0Id;
    const userId = req.userId || req.user?.sub;
    if (!userId || auth0Id !== userId) {
      await session.abortTransaction();
      res.status(403).json({ success: false, error: 'Not authorized' });
      return;
    }

    // Soft-delete: mark profile as deleted
    existingProfile.deletedAt = new Date();
    await existingProfile.save({ session });

    // Remove user from all workspace memberships
    await WorkspaceMember.deleteMany({ userId: auth0Id }).session(session);

    // Soft-delete all projects owned by this user
    await ProjectMetadata.updateMany(
      { userId: auth0Id, status: { $ne: 'deleted' } },
      { $set: { status: 'deleted', deletedAt: new Date() } }
    ).session(session);

    await session.commitTransaction();
    res.status(200).json({ success: true, message: 'Account deleted successfully' });
  } catch (error) {
    await session.abortTransaction();
    console.error('Error deleting account:', error);
    res.status(500).json({ success: false, error: 'Failed to delete account' });
  } finally {
    session.endSession();
  }
};
