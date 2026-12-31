// File: server/controllers/profile/profileHelpers.ts
import { Profile } from '../../models/Profile.mongoose.js';
import Workspace from '../../models/Workspace.mongoose.js';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';
import { grantCredits } from '../../billing/creditService.js';
import * as fs from 'fs';
import * as path from 'path';

import { FREE_WELCOME_CREDITS } from '../../billing/catalog.js';

export interface Auth0UserData {
  email: string;
  name?: string;
  picture?: string;
  sub?: string;
}

export interface SyncProfileRequest {
  email: string;
  name?: string;
  avatar?: string;
  sub?: string;
}

export interface UpdateProfileRequest {
  name?: string;
  avatar?: string;
  banner?: string;
  phonenumber?: string;
  username?: string;
  profileVisibility?: 'public' | 'private';
  bio?: string;
  location?: string;
}

export const generateRandomUsername = (): string => {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < 15; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
};

export const ensureUniqueUsername = async (baseUsername: string): Promise<string> => {
  const existing = await Profile.findOne({ username: baseUsername });
  if (!existing) return baseUsername;
  return `${baseUsername}${Math.floor(Math.random() * 10000)}`;
};

export const deleteOldAvatarFile = (avatarUrl: string): void => {
  try {
    const isLocalAvatar = avatarUrl &&
      (avatarUrl.startsWith('uploads/avatars') ||
        avatarUrl.startsWith('/uploads/avatars'));

    if (isLocalAvatar) {
      const filename = path.basename(avatarUrl);
      const filePath = path.join(process.cwd(), 'uploads', 'avatars', filename);

      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        console.log(`Deleted old avatar file: ${filename}`);
      }
    }
  } catch (error) {
    console.error('Error deleting old avatar file:', error);
  }
};

export const ensureDefaultWorkspace = async (userId: string, name: string, email?: string) => {
  try {
    const existingMembership = await WorkspaceMember.findOne({ userId });

    if (existingMembership) {
      return;
    }

    if (email) {
      const profileByEmail = await Profile.findOne({ email });

      if (profileByEmail) {
        const membershipByProfile = await WorkspaceMember.findOne({ userId: profileByEmail.auth0Id });

        if (membershipByProfile) {
          await WorkspaceMember.create({
            workspaceId: membershipByProfile.workspaceId,
            userId: userId,
            role: 'owner'
          });

          console.log(`[Workspace] Linked userId "${userId}" to existing workspace "${membershipByProfile.workspaceId}" for email "${email}"`);
          return;
        }
      }
    }

    console.log(`[Workspace] Creating default workspace for new user: ${userId}`);

    const workspaceName = `${name}'s Workspace`;
    const baseHandle = workspaceName.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
    const uniqueHandle = `${baseHandle}-${Math.floor(Math.random() * 10000)}`;

    const newWorkspace = await Workspace.create({
      name: workspaceName,
      handle: uniqueHandle,
      creditsBalance: FREE_WELCOME_CREDITS,
    });

    await WorkspaceMember.create({
      workspaceId: newWorkspace._id,
      userId: userId,
      role: 'owner'
    });

    // Keep the workspace balance and credit ledger aligned from the moment the
    // account is created. The deterministic key makes profile-sync retries safe.
    await grantCredits({
      workspaceId: newWorkspace._id,
      source: 'bonus',
      amount: FREE_WELCOME_CREDITS,
      grantKey: `welcome:${newWorkspace._id}`,
      metadata: {
        reason: 'New account welcome credits',
        userId,
      },
      syncWorkspaceBalance: false,
    });

    console.log(`[Workspace] Successfully created default workspace ${newWorkspace._id} with ${FREE_WELCOME_CREDITS} welcome credits`);
  } catch (error) {
    console.error('[Workspace] Error ensuring default workspace:', error);
  }
};
