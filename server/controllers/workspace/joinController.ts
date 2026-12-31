import { Request, Response } from 'express';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';
import WorkspaceInvite from '../../models/WorkspaceInvite.mongoose.js';
import WorkspaceLinkInvite from '../../models/WorkspaceLinkInvite.mongoose.js';
import { Profile } from '../../models/Profile.mongoose.js';
import { assertTeamMembershipAvailable } from '../../billing/entitlements.js';

export const joinWorkspace = async (req: Request, res: Response) => {
  try {
    const token = req.body.token;
    if (!token) return res.status(400).json({ error: 'Token is required' });

    // @ts-ignore
    const userId = req.userId as string | undefined;
    if (!userId) return res.status(401).json({ error: 'Authentication required to join workspace' });

    let linkInvite = await WorkspaceLinkInvite.findOne({ token, expiresAt: { $gt: new Date() } });
    let emailInvite = null;
    if (!linkInvite) {
      emailInvite = await WorkspaceInvite.findOne({ token, status: 'pending', expiresAt: { $gt: new Date() } });
    }

    if (!linkInvite && !emailInvite) return res.status(400).json({ error: 'Invalid or expired token' });

    const existingProfile = await Profile.findOne({ auth0Id: userId }).select('email').lean();
    const authenticatedEmail = (existingProfile?.email || req.userEmail || '').trim().toLowerCase();
    if (emailInvite && (!authenticatedEmail || authenticatedEmail !== emailInvite.email.trim().toLowerCase())) {
      return res.status(403).json({ error: 'This invitation was issued to a different email address' });
    }

    const invite = linkInvite || emailInvite;
    const workspaceId = invite!.workspaceId;
    const role = invite!.role;

    let userProfile = await Profile.findOne({ auth0Id: userId });
    if (!userProfile) {
      const extractedEmail = authenticatedEmail || `${userId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 40)}@placeholder.email`;
      try {
        userProfile = await Profile.create({ auth0Id: userId, email: extractedEmail, name: extractedEmail.split('@')[0] || 'New User' });
      } catch (createErr: any) {
        if (createErr.code !== 11000) console.error(`[WorkspaceJoin] Failed to create bare profile:`, createErr);
      }
    }

    const existingMembership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (existingMembership) {
      if (emailInvite) await WorkspaceInvite.findByIdAndDelete(emailInvite._id);
      if (linkInvite) await WorkspaceLinkInvite.findByIdAndDelete(linkInvite._id);
      return res.json({ success: true, message: 'Already a member', workspaceId });
    }

    await assertTeamMembershipAvailable(String(workspaceId));

    await WorkspaceMember.create({ workspaceId, userId, role });

    if (emailInvite) await WorkspaceInvite.findByIdAndDelete(emailInvite._id);
    if (linkInvite) await WorkspaceLinkInvite.findByIdAndDelete(linkInvite._id);

    res.json({ success: true, message: 'Successfully joined workspace', workspaceId });
  } catch (error: any) {
    console.error('[WorkspaceController] Error joining workspace:', error);
    res.status(error?.status ?? 500).json({ error: error?.message ?? 'Failed to join workspace' });
  }
};

export const leaveWorkspace = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { workspaceId } = req.params;
    const { newOwnerId } = req.body;

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership) return res.status(404).json({ error: 'You are not a member of this workspace' });

    if (membership.role === 'owner') {
      if (!newOwnerId) return res.status(400).json({ error: 'Owner must assign a new owner before leaving' });
      const newOwnerMembership = await WorkspaceMember.findOne({ workspaceId, userId: newOwnerId });
      if (!newOwnerMembership) return res.status(400).json({ error: 'Selected new owner is not a member' });
      newOwnerMembership.role = 'owner';
      await newOwnerMembership.save();
      console.log(`[WorkspaceController] Transferred ownership of workspace ${workspaceId} from ${userId} to ${newOwnerId}`);
    }

    await WorkspaceMember.deleteOne({ workspaceId, userId });
    console.log(`[WorkspaceController] User ${userId} left workspace ${workspaceId}`);
    res.json({ success: true, message: 'Successfully left workspace' });
  } catch (error) {
    console.error('[WorkspaceController] Error leaving workspace:', error);
    res.status(500).json({ error: 'Failed to leave workspace' });
  }
};
