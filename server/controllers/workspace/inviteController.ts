import { Request, Response } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import Workspace from '../../models/Workspace.mongoose.js';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';
import WorkspaceInvite from '../../models/WorkspaceInvite.mongoose.js';
import WorkspaceLinkInvite from '../../models/WorkspaceLinkInvite.mongoose.js';
import { Profile } from '../../models/Profile.mongoose.js';
import { getResendClient } from '../workspaceController.js';
import { getAppOrigin, getInviteFromAddress } from '../../utils/appOrigin.js';
import { assertTeamMembershipAvailable } from '../../billing/entitlements.js';

const INVITE_EXPIRY_DAYS = 7;

async function getRecipientEmail(req: Request): Promise<string | null> {
  const userId = req.userId;
  if (!userId) return null;
  const profile = await Profile.findOne({ auth0Id: userId }).select('email').lean();
  const email = profile?.email || req.userEmail;
  return typeof email === 'string' && email.trim()
    ? email.trim().toLowerCase()
    : null;
}

/** List pending email invitations addressed to the authenticated user. */
export const getReceivedInvitations = async (req: Request, res: Response) => {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    const email = await getRecipientEmail(req);
    if (!email) return res.json({ success: true, data: [] });

    const invites = await WorkspaceInvite.find({
      email,
      status: 'pending',
      expiresAt: { $gt: new Date() },
    })
      .sort({ createdAt: -1 })
      .lean();

    const workspaceIds = invites.map((invite: any) => invite.workspaceId);
    const inviterIds = [...new Set(invites.map((invite: any) => invite.inviterId))];
    const [workspaces, inviters] = await Promise.all([
      Workspace.find({ _id: { $in: workspaceIds } }).select('name avatar').lean(),
      Profile.find({ auth0Id: { $in: inviterIds } }).select('auth0Id name').lean(),
    ]);
    const workspaceById = new Map(
      workspaces.map((workspace: any) => [String(workspace._id), workspace]),
    );
    const inviterById = new Map(
      inviters.map((profile: any) => [profile.auth0Id, profile]),
    );

    const data = invites.flatMap((invite: any) => {
      const workspace = workspaceById.get(String(invite.workspaceId));
      if (!workspace) return [];
      const inviter = inviterById.get(invite.inviterId);
      return [{
        id: String(invite._id),
        workspaceId: String(invite.workspaceId),
        workspaceName: workspace.name || 'Workspace',
        workspaceAvatar: workspace.avatar || null,
        inviterName: inviter?.name || 'A workspace admin',
        role: invite.role,
        createdAt: invite.createdAt,
        expiresAt: invite.expiresAt,
      }];
    });

    return res.json({ success: true, data });
  } catch (error) {
    console.error('[WorkspaceInvite] Failed to load received invitations', error);
    return res.status(500).json({ error: 'Failed to load workspace invitations' });
  }
};

/** Accept a pending email invitation without requiring the email-link token. */
export const acceptReceivedInvitation = async (req: Request, res: Response) => {
  try {
    const userId = req.userId;
    const { inviteId } = req.params;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    if (!mongoose.isValidObjectId(inviteId)) {
      return res.status(400).json({ error: 'Invalid invitation identifier' });
    }

    const email = await getRecipientEmail(req);
    if (!email) {
      return res.status(409).json({ error: 'Add an email address to your profile before accepting invitations' });
    }

    const invite = await WorkspaceInvite.findOne({
      _id: inviteId,
      email,
      status: 'pending',
      expiresAt: { $gt: new Date() },
    });
    if (!invite) return res.status(404).json({ error: 'Invitation not found or expired' });

    const workspaceExists = await Workspace.exists({ _id: invite.workspaceId });
    if (!workspaceExists) {
      await WorkspaceInvite.deleteOne({ _id: invite._id });
      return res.status(410).json({ error: 'This workspace no longer exists' });
    }

    await assertTeamMembershipAvailable(String(invite.workspaceId));

    try {
      await WorkspaceMember.updateOne(
        { workspaceId: invite.workspaceId, userId },
        {
          $setOnInsert: {
            workspaceId: invite.workspaceId,
            userId,
            role: invite.role,
            creditsConsumed: 0,
            joinedAt: new Date(),
          },
        },
        { upsert: true },
      );
    } catch (error: any) {
      // Concurrent acceptance may race the unique workspace/user index.
      if (error?.code !== 11000) throw error;
    }

    await WorkspaceInvite.deleteOne({ _id: invite._id });
    return res.json({
      success: true,
      data: { workspaceId: String(invite.workspaceId) },
    });
  } catch (error: any) {
    console.error('[WorkspaceInvite] Failed to accept received invitation', error);
    return res.status(error?.status ?? 500).json({ error: error?.message ?? 'Failed to accept workspace invitation' });
  }
};

/** Decline only an invitation addressed to the authenticated user's email. */
export const declineReceivedInvitation = async (req: Request, res: Response) => {
  try {
    const { inviteId } = req.params;
    if (!mongoose.isValidObjectId(inviteId)) {
      return res.status(400).json({ error: 'Invalid invitation identifier' });
    }
    const email = await getRecipientEmail(req);
    if (!email) return res.status(404).json({ error: 'Invitation not found or expired' });

    const deleted = await WorkspaceInvite.findOneAndDelete({
      _id: inviteId,
      email,
      status: 'pending',
      expiresAt: { $gt: new Date() },
    });
    if (!deleted) return res.status(404).json({ error: 'Invitation not found or expired' });

    return res.json({ success: true });
  } catch (error) {
    console.error('[WorkspaceInvite] Failed to decline received invitation', error);
    return res.status(500).json({ error: 'Failed to decline workspace invitation' });
  }
};

export const getPendingInvites = async (req: Request, res: Response) => {
  try {
    const { workspaceId } = req.params;
    const userId = req.userId;
    const membership = await WorkspaceMember.findOne({ workspaceId, userId }).select('role').lean();
    if (!membership || !['owner', 'admin'].includes(membership.role)) {
      return res.status(403).json({ error: 'Only owners and admins can view invitations' });
    }

    const [emailInvites, linkInvites] = await Promise.all([
      WorkspaceInvite.find({ workspaceId, status: 'pending', expiresAt: { $gt: new Date() } })
        .select('_id email role inviterId expiresAt createdAt')
        .lean(),
      WorkspaceLinkInvite.find({ workspaceId, expiresAt: { $gt: new Date() } })
        .select('_id token role inviterId expiresAt createdAt')
        .lean(),
    ]);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ success: true, data: { emailInvites, linkInvites } });
  } catch (error) {
    console.error('[WorkspaceController] Error fetching invites:', error);
    res.status(500).json({ error: 'Failed to fetch invites' });
  }
};

export const inviteMember = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const inviterId = req.userId as string;
    const { workspaceId } = req.params;
    const { email, role } = req.body;

    if (!email || !role) return res.status(400).json({ error: 'Email and role are required' });
    if (!['admin', 'editor', 'viewer'].includes(role)) {
      return res.status(400).json({ error: 'Role must be admin, editor, or viewer' });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ error: 'Enter a valid email address' });
    }
    const recipientDomain = normalizedEmail.split('@')[1] || 'unknown';
    const requestLog = { workspaceId, recipientDomain, role };

    const inviterMembership = await WorkspaceMember.findOne({ workspaceId, userId: inviterId });
    if (!inviterMembership || !['owner', 'admin'].includes(inviterMembership.role)) {
      return res.status(403).json({ error: 'Only owners and admins can invite members' });
    }
    await assertTeamMembershipAvailable(String(workspaceId));

    const existingInvite = await WorkspaceInvite.findOne({ workspaceId, email: normalizedEmail, status: 'pending', expiresAt: { $gt: new Date() } });
    if (existingInvite) return res.status(409).json({ error: 'Invite already sent to this email' });

    const existingProfile = await Profile.findOne({ email: normalizedEmail });
    if (existingProfile) {
      const existingMemberRecord = await WorkspaceMember.findOne({ workspaceId, userId: existingProfile.auth0Id });
      if (existingMemberRecord) return res.status(409).json({ error: 'User is already a member' });
    }

    const token = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000);

    const invite = await WorkspaceInvite.create({ workspaceId, email: normalizedEmail, role, token, inviterId, expiresAt });
    const inviteId = String(invite._id);

    const resendClient = getResendClient();
    if (!resendClient) {
      const cleanup = await WorkspaceInvite.deleteOne({ _id: invite._id });
      console.error('[WorkspaceInvite] Delivery skipped: Resend is not configured', {
        ...requestLog,
        inviteId,
        cleanupDeletedCount: cleanup.deletedCount,
      });
      return res.status(503).json({
        error: 'Email delivery is not configured. Use an invite link or contact an administrator.',
      });
    }

    const appUrl = getAppOrigin();
    const inviteUrl = `${appUrl}/join?token=${token}`;
    const sender = getInviteFromAddress();
    try {
      const emailResult = await resendClient.emails.send({
        from: sender,
        to: normalizedEmail,
        subject: `You're invited to join a workspace on Bump AI`,
        html: `<p>You've been invited to join a workspace as <strong>${role}</strong>.</p><p><a href="${inviteUrl}">Click here to accept</a></p>`,
        text: `You've been invited to join a workspace on Bump AI as ${role}. Accept the invitation: ${inviteUrl}`,
        tags: [
          { name: 'category', value: 'workspace_invite' },
          { name: 'workspace_id', value: String(workspaceId) },
          { name: 'invite_id', value: inviteId },
        ],
      }, {
        idempotencyKey: `workspace-invite/${inviteId}`,
      });

      if (emailResult.error) {
        throw new Error(emailResult.error.message);
      }
      console.info('[WorkspaceInvite] Resend accepted email', {
        ...requestLog,
        inviteId,
        providerMessageId: emailResult.data?.id || null,
      });
    } catch (emailError) {
      const cleanup = await WorkspaceInvite.deleteOne({ _id: invite._id });
      console.error('[WorkspaceInvite] Resend submission failed', {
        ...requestLog,
        inviteId,
        error: emailError instanceof Error
          ? { name: emailError.name, message: emailError.message }
          : String(emailError),
        cleanupDeletedCount: cleanup.deletedCount,
      });
      return res.status(502).json({
        error: 'The invitation email could not be delivered. Verify the Resend sender domain or use an invite link.',
      });
    }

    res.status(201).json({
      success: true,
      data: { id: inviteId, email: normalizedEmail, role, expiresAt },
    });
  } catch (error: any) {
    console.error('[WorkspaceInvite] Unexpected invitation failure', error);
    res.status(error?.status ?? 500).json({ error: error?.message ?? 'Failed to invite member' });
  }
};

export const createInviteLink = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const inviterId = req.userId as string;
    const { workspaceId } = req.params;
    const { role } = req.body;

    if (!['editor', 'viewer'].includes(role)) {
      return res.status(400).json({ error: 'Role must be editor or viewer' });
    }

    const inviterMembership = await WorkspaceMember.findOne({ workspaceId, userId: inviterId });
    if (!inviterMembership || !['owner', 'admin'].includes(inviterMembership.role)) {
      return res.status(403).json({ error: 'Only owners and admins can create invite links' });
    }
    await assertTeamMembershipAvailable(String(workspaceId));

    const workspace = await Workspace.findById(workspaceId);
    if (workspace?.allowInviteLinks === false) {
      return res.status(403).json({ error: 'Invite links are disabled by workspace settings' });
    }

    const token = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const linkInvite = await WorkspaceLinkInvite.create({ workspaceId, role, token, inviterId, expiresAt });
    res.json({ success: true, data: linkInvite });
  } catch (error: any) {
    console.error('[WorkspaceController] Error creating invite link:', error);
    res.status(error?.status ?? 500).json({ error: error?.message ?? 'Failed to create invite link' });
  }
};

export const revokeInvite = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const inviterId = req.userId as string;
    const { workspaceId, inviteId } = req.params;
    const { type } = req.query;

    const inviterMembership = await WorkspaceMember.findOne({ workspaceId, userId: inviterId });
    if (!inviterMembership || !['owner', 'admin'].includes(inviterMembership.role)) {
      return res.status(403).json({ error: 'Only owners and admins can revoke invites' });
    }

    if (type === 'email') {
      const deleted = await WorkspaceInvite.findOneAndDelete({ _id: inviteId, workspaceId });
      if (!deleted) return res.status(404).json({ error: 'Invite not found' });
    } else if (type === 'link') {
      const deleted = await WorkspaceLinkInvite.findOneAndDelete({ _id: inviteId, workspaceId });
      if (!deleted) return res.status(404).json({ error: 'Invite link not found' });
    } else {
      return res.status(400).json({ error: 'Invalid invite type' });
    }

    res.json({ success: true, message: 'Invite revoked successfully' });
  } catch (error) {
    console.error('[WorkspaceController] Error revoking invite:', error);
    res.status(500).json({ error: 'Failed to revoke invite' });
  }
};
