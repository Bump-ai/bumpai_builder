// File: server/controllers/profile/profileSyncController.ts
import crypto from 'node:crypto';
import { authenticatedProfileIdentity, ProfileIdentityUnavailableError } from '../../authenticatedProfileEmail.js';
import { Profile } from '../../models/Profile.mongoose.js';
import { queueWelcomeEmail, welcomeEmailEnabled } from '../../services/PlatformWelcomeEmailService.js';
import { generateRandomUsername, ensureUniqueUsername, ensureDefaultWorkspace, SyncProfileRequest } from './profileHelpers.js';

import { referringMember } from '../../billing/referrals.js';
import { queueAdsSignup } from '../../services/platformAdConversions.js';

export const syncProfile = async (req: any, res: any): Promise<void> => {
  try {
    const { name, avatar, sub }: SyncProfileRequest = req.body;
    const auth0Id = req.userId as string | undefined;

    if (!auth0Id) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }
    if (sub && sub !== auth0Id) {
      res.status(403).json({ success: false, error: 'Profile identity does not match the authenticated account' });
      return;
    }
    const identity = await authenticatedProfileIdentity(auth0Id, req.userEmail, req.headers.authorization, {
      tokenEmailVerified: req.auth?.email_verified,
    });

    const placeholderId = crypto.createHash('sha256').update(auth0Id).digest('hex').slice(0, 24);
    const email = identity.email || `${placeholderId}@placeholder.email`;

    const ip = (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'Unknown') as string;
    const country = (req.headers['cf-ipcountry'] || 'Unknown') as string;
    const userAgent = (req.headers['user-agent'] || 'Unknown') as string;

    const existingProfile = await Profile.findOne({ auth0Id }).select('+welcomeEmail');

    if (!existingProfile) {
      const emailOwner = await Profile.findOne({ email }).select('auth0Id').lean();
      if (emailOwner && emailOwner.auth0Id !== auth0Id) {
        res.status(409).json({ success: false, error: 'Authenticated email is already linked to another account' });
        return;
      }
    }

    await ensureDefaultWorkspace(auth0Id, name || email.split('@')[0], email);

    if (existingProfile) {
      let needsSave = false;

      if (!existingProfile.username) {
        existingProfile.username = await ensureUniqueUsername(generateRandomUsername());
        needsSave = true;
      }

      if (existingProfile.email.includes('@placeholder.email') && email && !email.includes('@placeholder.email')) {
        const emailOwner = await Profile.findOne({ email, _id: { $ne: existingProfile._id } }).select('_id').lean();
        if (emailOwner) {
          res.status(409).json({ success: false, error: 'Authenticated email is already linked to another account' });
          return;
        }
        existingProfile.email = email;
        if (name) {
          existingProfile.name = name;
        } else {
          existingProfile.name = email.split('@')[0];
        }
        needsSave = true;
        console.log(`[ProfileSync] Updated placeholder profile with real email: ${email}`);
      }

      if (!existingProfile.knownDevices) {
        existingProfile.knownDevices = [];
      }

      const deviceIndex = existingProfile.knownDevices.findIndex(d => d.ip === ip && d.userAgent === userAgent);

      if (deviceIndex > -1) {
        existingProfile.knownDevices[deviceIndex].lastSeen = new Date();
        needsSave = true;
      } else {
        existingProfile.knownDevices.unshift({ ip, country, userAgent, lastSeen: new Date() });
        if (existingProfile.knownDevices.length > 6) {
          existingProfile.knownDevices.pop();
        }
        needsSave = true;
      }

      if (needsSave) {
        await existingProfile.save();
      }

      await queueWelcomeEmail(existingProfile, identity);
      res.status(200).json({
        success: true,
        data: existingProfile,
        message: 'Profile already exists',
      });
      return;
    }

    try {
      const randomUsername = await ensureUniqueUsername(generateRandomUsername());
      const newProfile = await Profile.create({
        auth0Id,
        referredByMember: await referringMember(req.body.referralCode, auth0Id),
        name: name || email.split('@')[0],
        email: email,
        avatar: avatar,
        username: randomUsername,
        ...(welcomeEmailEnabled() ? { welcomeEmail: { eligible: true } } : {}),
        knownDevices: [{ ip, country, userAgent, lastSeen: new Date() }]
      });

      await queueAdsSignup(req, String(newProfile._id), new Date())
        .catch(() => console.warn('[Ads conversions] Could not record signup'));
      await queueWelcomeEmail(newProfile, identity);
      res.status(201).json({
        success: true,
        data: newProfile,
        message: 'Profile created successfully',
      });
    } catch (createError: any) {
      if (createError.code === 11000) {
        console.warn(`[ProfileSync] Caught duplicate key error for ${email}. Another process already created the profile.`);
        const lateProfile = await Profile.findOne({ auth0Id });
        if (!lateProfile) throw createError;
        res.status(200).json({
          success: true,
          data: lateProfile,
          message: 'Profile already existed (handled race condition)',
        });
      } else {
        throw createError;
      }
    }
  } catch (error) {
    if (error instanceof ProfileIdentityUnavailableError) {
      res.status(503).json({ success: false, error: error.message });
      return;
    }
    console.error('Error syncing profile:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to sync profile',
    });
  }
};

export const getProfile = async (req: any, res: any): Promise<void> => {
  try {
    const auth0Id = req.userId as string | undefined;
    if (!auth0Id) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    const profile = await Profile.findOne({ auth0Id });

    if (!profile) {
      res.status(404).json({
        success: false,
        error: 'Profile not found',
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: profile,
    });
  } catch (error) {
    console.error('Error fetching profile:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch profile',
    });
  }
};

export const uploadAvatar = async (req: any, res: any): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({
        success: false,
        error: 'No file uploaded',
      });
      return;
    }

    const avatarUrl = `uploads/avatars/${req.file.filename}`;

    res.status(200).json({
      success: true,
      avatarUrl: avatarUrl,
      message: 'Avatar uploaded successfully',
    });
  } catch (error) {
    console.error('Error uploading avatar:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to upload avatar',
      message: (error as Error).message,
    });
  }
};

export const testProfile = async (req: any, res: any): Promise<void> => {
  try {
    const testEmail = 'test@example.com';
    const testName = 'Test User';

    let profile = await Profile.findOne({ email: testEmail });

    if (!profile) {
      profile = await Profile.create({
        name: testName,
        email: testEmail,
        avatar: 'https://via.placeholder.com/150',
      });
    }

    res.status(200).json({
      success: true,
      message: 'Profile test successful',
      data: profile,
    });
  } catch (error) {
    console.error('Error testing profile:', error);
    res.status(500).json({
      success: false,
      error: 'Profile test failed',
      message: (error as Error).message,
    });
  }
};
