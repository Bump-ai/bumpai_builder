import { Request, Response } from 'express';
import { Profile } from '../models/Profile.mongoose.js';
import { storageClient } from './workspaceController.js';
import sharp from 'sharp';
import { getProjectsBucketName } from '../utils/runtimeStorageConfig.js';

const getBucketName = () => {
  return getProjectsBucketName();
};

export const uploadProfileAvatar = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { profileId } = req.params;

    const profile = await Profile.findById(profileId);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    if (profile.auth0Id !== userId) return res.status(403).json({ error: 'Not authorized' });
    if (!req.file) return res.status(400).json({ error: 'No profile image was uploaded' });

    const bucket = storageClient.bucket(getBucketName());
    const processedImage = await sharp(req.file.buffer)
      .rotate()
      .resize(800, 800, { fit: 'cover', position: 'attention' })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer();

    const avatarFileName = `profiles/${profileId}/avatar.jpg`;
    const avatarFile = bucket.file(avatarFileName);
    await avatarFile.save(processedImage, {
      metadata: {
        contentType: 'image/jpeg',
        cacheControl: 'public, max-age=31536000',
      },
      resumable: false,
    });

    const avatarUrl = `/api/profiles/${profileId}/avatar?v=${Date.now()}`;
    profile.avatar = avatarUrl;
    await profile.save();

    console.log(`[ProfileAvatarController] Avatar updated for profile ${profileId}`);
    res.json({ success: true, avatarUrl });
  } catch (error) {
    console.error('[ProfileAvatarController] Error uploading avatar:', error);
    res.status(500).json({ error: 'Failed to upload avatar' });
  }
};

export const serveProfileAvatar = async (req: Request, res: Response) => {
  try {
    const { profileId } = req.params;
    const bucket = storageClient.bucket(getBucketName());
    const fileName = `profiles/${profileId}/avatar.jpg`;
    const file = bucket.file(fileName);

    const [exists] = await file.exists();
    if (!exists) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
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
    console.error('[ProfileAvatarController] Error serving avatar:', error);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to serve avatar' });
  }
};

export const uploadProfileBanner = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { profileId } = req.params;

    const profile = await Profile.findById(profileId);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    if (profile.auth0Id !== userId) return res.status(403).json({ error: 'Not authorized' });
    if (!req.file) return res.status(400).json({ error: 'No banner image was uploaded' });

    const bucket = storageClient.bucket(getBucketName());
    const processedImage = await sharp(req.file.buffer)
      .rotate()
      .resize(1920, 480, { fit: 'cover', position: 'attention' })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer();

    const bannerFileName = `profiles/${profileId}/banner.jpg`;
    const bannerFile = bucket.file(bannerFileName);
    await bannerFile.save(processedImage, {
      metadata: {
        contentType: 'image/jpeg',
        cacheControl: 'public, max-age=31536000',
      },
      resumable: false,
    });

    const bannerUrl = `/api/profiles/${profileId}/banner?v=${Date.now()}`;
    profile.banner = bannerUrl;
    await profile.save();

    console.log(`[ProfileBannerController] Banner updated for profile ${profileId}`);
    res.json({ success: true, bannerUrl });
  } catch (error) {
    console.error('[ProfileBannerController] Error uploading banner:', error);
    res.status(500).json({ error: 'Failed to upload banner' });
  }
};

export const serveProfileBanner = async (req: Request, res: Response) => {
  try {
    const { profileId } = req.params;
    const bucket = storageClient.bucket(getBucketName());
    const fileName = `profiles/${profileId}/banner.jpg`;
    const file = bucket.file(fileName);

    const [exists] = await file.exists();
    if (!exists) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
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
    console.error('[ProfileBannerController] Error serving banner:', error);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to serve banner' });
  }
};

export const deleteProfileAvatar = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { profileId } = req.params;

    const profile = await Profile.findById(profileId);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    if (profile.auth0Id !== userId) return res.status(403).json({ error: 'Not authorized' });

    const bucket = storageClient.bucket(getBucketName());
    const fileName = `profiles/${profileId}/avatar.jpg`;
    const file = bucket.file(fileName);

    const [exists] = await file.exists();
    if (exists) await file.delete();

    profile.avatar = undefined;
    await profile.save();

    console.log(`[ProfileAvatarController] Avatar removed for profile ${profileId}`);
    res.json({ success: true });
  } catch (error) {
    console.error('[ProfileAvatarController] Error removing avatar:', error);
    res.status(500).json({ error: 'Failed to remove avatar' });
  }
};

export const deleteProfileBanner = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { profileId } = req.params;

    const profile = await Profile.findById(profileId);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    if (profile.auth0Id !== userId) return res.status(403).json({ error: 'Not authorized' });

    const bucket = storageClient.bucket(getBucketName());
    const fileName = `profiles/${profileId}/banner.jpg`;
    const file = bucket.file(fileName);

    const [exists] = await file.exists();
    if (exists) await file.delete();

    profile.banner = undefined;
    await profile.save();

    console.log(`[ProfileBannerController] Banner removed for profile ${profileId}`);
    res.json({ success: true });
  } catch (error) {
    console.error('[ProfileBannerController] Error removing banner:', error);
    res.status(500).json({ error: 'Failed to remove banner' });
  }
};
