import { Request, Response } from 'express';
import { linkedConnectionsAllow, sharingRestriction } from '../services/connectionSharing.js';
import crypto from 'crypto';
import Workspace from '../models/Workspace.mongoose.js';
import ProjectInvite from '../models/ProjectInvite.mongoose.js';
import ProjectLinkInvite from '../models/ProjectLinkInvite.mongoose.js';
import ProjectShareToken from '../models/ProjectShareToken.mongoose.js';
import { Profile } from '../models/Profile.mongoose.js';
import { checkProjectAccess } from '../utils/workspaceUtils.js';
import { getProjectAndCheckAccess, getResendClient, INVITE_EXPIRY_DAYS, SHARE_TOKEN_EXPIRY_DAYS } from './projectShareHelpers.js';
import { getAppOrigin, getInviteFromAddress } from '../utils/appOrigin.js';
import { previewSharePage, signPreviewShare } from '../services/SharedPreview.js';
import { canAssignProjectViewer, PROJECT_VIEWER_PLAN_REQUIRED } from '../billing/entitlements.js';

export const inviteByEmail = async (req: Request, res: Response) => {
  try {
    const ctx = await getProjectAndCheckAccess(req, res, 'editor');
    if (!ctx) return;
    const { project, userId: inviterId } = ctx;

    const { email, role } = req.body;
    if (!email || !role) return res.status(400).json({ error: 'Email and role are required' });
    if (!['editor', 'viewer'].includes(role)) return res.status(400).json({ error: 'Role must be editor or viewer' });

    const normalizedEmail = String(email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ error: 'Enter a valid email address' });
    }
    if (role === 'viewer' && !await canAssignProjectViewer(project.workspaceId?.toString())) {
      return res.status(403).json({ error: PROJECT_VIEWER_PLAN_REQUIRED });
    }

    const existingProfile = await Profile.findOne({ email: normalizedEmail });
    if (!await linkedConnectionsAllow(project, existingProfile?.auth0Id)) return res.status(403).json({ error: sharingRestriction });
    if (existingProfile && existingProfile.auth0Id) {
      const access = await checkProjectAccess(project, existingProfile.auth0Id);
      if (access.hasAccess) {
        return res.status(409).json({ error: 'User already has access to this project' });
      }
    }

    const existingInvite = await ProjectInvite.findOne({ projectId: project._id, email: normalizedEmail, status: 'pending', expiresAt: { $gt: new Date() } });
    if (existingInvite) return res.status(409).json({ error: 'Invite already sent to this email' });

    const token = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000);

    const invite = await ProjectInvite.create({
      projectId: project._id,
      email: normalizedEmail,
      role,
      token,
      inviterId: inviterId || '',
      expiresAt
    });

    const resendClient = getResendClient();
    if (resendClient) {
      const appUrl = getAppOrigin();
      const inviteUrl = `${appUrl}/join-project?token=${token}`;
      console.log(`[ProjectShare] Sending project invitation email to ${normalizedEmail}`);
      try {
        const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
          '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        })[character] || character);
        const emailResult = await resendClient.emails.send({
          from: getInviteFromAddress(),
          to: normalizedEmail,
          subject: `You're invited to collaborate on "${String(project.name).replace(/[\r\n]/g, ' ')}"`,
          html: `<p>You've been invited to collaborate on <strong>${escapeHtml(String(project.name))}</strong> as <strong>${escapeHtml(role)}</strong>.</p><p><a href="${inviteUrl}">Click here to accept</a></p>`,
          text: `You've been invited to collaborate on ${project.name} as ${role}. Accept the invitation: ${inviteUrl}`,
        });
        console.log(`[ProjectShare] Email provider accepted invitation:`, emailResult.data?.id || 'accepted');
      } catch (emailError: any) {
        console.error(`[ProjectShare] Failed to send invitation email:`, emailError.message);
        // Don't fail the whole request if email fails - invite is still stored in DB
      }
    } else {
      console.warn(`[ProjectShare] Resend client not available. Email invite to ${email} was NOT sent. Invite stored in DB only.`);
    }

    res.status(201).json({
      success: true,
      data: { id: String(invite._id), email: normalizedEmail, role, expiresAt },
    });
  } catch (error: any) {
    console.error('[ProjectShare] Error inviting by email:', error.message);
    console.error('[ProjectShare] Full error:', error);
    res.status(500).json({ error: 'Failed to send invitation' });
  }
};

export const createInviteLink = async (req: Request, res: Response) => {
  try {
    const ctx = await getProjectAndCheckAccess(req, res, 'editor');
    if (!ctx) return;
    const { project, userId: inviterId } = ctx;

    const { role } = req.body;
    if (!role) return res.status(400).json({ error: 'Role is required' });
    if (!['editor', 'viewer'].includes(role)) return res.status(400).json({ error: 'Role must be editor or viewer' });
    if (role === 'viewer' && !await canAssignProjectViewer(project.workspaceId?.toString())) {
      return res.status(403).json({ error: PROJECT_VIEWER_PLAN_REQUIRED });
    }

    const token = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000);

    const linkInvite = await ProjectLinkInvite.create({
      projectId: project._id,
      role,
      token,
      inviterId: inviterId || '',
      expiresAt
    });

    const appUrl = getAppOrigin();
    const inviteUrl = `${appUrl}/join-project?token=${token}`;

    res.json({ success: true, data: { ...linkInvite.toObject(), inviteUrl } });
  } catch (error) {
    console.error('[ProjectShare] Error creating invite link:', error);
    res.status(500).json({ error: 'Failed to create invite link' });
  }
};

export const generatePreviewToken = async (req: Request, res: Response) => {
  try {
    const ctx = await getProjectAndCheckAccess(req, res, 'editor');
    if (!ctx) return;
    const { project, userId: inviterId } = ctx;

    if (project.workspaceId) {
      const workspace = await Workspace.findById(project.workspaceId);
      if (workspace?.allowPublicPreviewLinks === false) {
        return res.status(403).json({ error: 'Public preview links are disabled by workspace settings' });
      }
    }

    const secret = process.env.PROJECT_SHARE_SECRET;
    if (!secret) return res.status(500).json({ error: 'Share secret not configured' });

    const tokenId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + SHARE_TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : undefined;
    const allowComments = req.body?.allowComments === true;
    const token = signPreviewShare(String(project.aiProjectId), tokenId, expiresAt, secret);

    await ProjectShareToken.create({
      projectId: project._id,
      role: 'viewer',
      tokenId,
      name,
      allowComments,
      inviterId: inviterId || '',
      expiresAt
    });

    const previewUrl = previewSharePage(token);

    res.json({ success: true, data: { token, previewUrl, expiresAt, tokenId } });
  } catch (error) {
    console.error('[ProjectShare] Error generating preview token:', error);
    res.status(500).json({ error: 'Failed to generate preview token' });
  }
};
