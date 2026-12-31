import { Request, Response } from 'express';
import ProjectInvite from '../models/ProjectInvite.mongoose.js';
import ProjectLinkInvite from '../models/ProjectLinkInvite.mongoose.js';
import ProjectShareToken from '../models/ProjectShareToken.mongoose.js';
import { Profile } from '../models/Profile.mongoose.js';
import { getProjectAndCheckAccess, enrichProfile } from './projectShareHelpers.js';
import { previewSharePage, signPreviewShare } from '../services/SharedPreview.js';
import { canAssignProjectViewer, PROJECT_VIEWER_PLAN_REQUIRED } from '../billing/entitlements.js';

export const getAccessList = async (req: Request, res: Response) => {
  try {
    const ctx = await getProjectAndCheckAccess(req, res, 'editor');
    if (!ctx) return;
    const { project } = ctx;

    const [creatorProfile, canAssignViewer] = await Promise.all([
      enrichProfile(project.creatorId),
      canAssignProjectViewer(project.workspaceId?.toString()),
    ]);

    const sharedUserIds = (project.sharedWith || []).map((s: any) => s.userId);
    const sharedProfiles = await Profile.find({ auth0Id: { $in: sharedUserIds } }).lean();
    const sharedProfileMap = new Map(sharedProfiles.map(p => [p.auth0Id, p]));

    const sharedUsers = (project.sharedWith || []).map((s: any) => {
      const profile = sharedProfileMap.get(s.userId);
      return {
        userId: s.userId,
        role: s.role,
        addedAt: s.addedAt,
        name: profile?.name || s.userId,
        email: profile?.email || '',
        picture: profile?.avatar || '',
        accessType: 'shared'
      };
    });

    const emailInvites = await ProjectInvite.find({
      projectId: project._id,
      status: 'pending',
      expiresAt: { $gt: new Date() }
    }).select('_id email role inviterId expiresAt createdAt').lean();

    const linkInvites = await ProjectLinkInvite.find({
      projectId: project._id,
      expiresAt: { $gt: new Date() }
    }).lean();

    const previewTokens = await ProjectShareToken.find({
      projectId: project._id,
      status: 'active',
      expiresAt: { $gt: new Date() }
    }).sort({ createdAt: -1 }).lean();

    res.json({
      success: true,
      data: { creator: creatorProfile, sharedUsers, emailInvites, linkInvites, canAssignViewer,
        previewTokens: previewTokens.map(({ tokenId, name, allowComments, expiresAt }) => ({
          tokenId, name, allowComments, expiresAt,
          url: process.env.PROJECT_SHARE_SECRET ? previewSharePage(signPreviewShare(
            String(project.aiProjectId), tokenId, expiresAt, process.env.PROJECT_SHARE_SECRET,
          )) : undefined,
        })),
      }
    });
  } catch (error) {
    console.error('[ProjectShare] Error fetching access list:', error);
    res.status(500).json({ error: 'Failed to fetch access list' });
  }
};

export const revokeInvite = async (req: Request, res: Response) => {
  try {
    const ctx = await getProjectAndCheckAccess(req, res, 'editor');
    if (!ctx) return;
    const { project } = ctx;
    const { inviteId } = req.params;
    const { type } = req.query;

    if (type === 'email') {
      const deleted = await ProjectInvite.findOneAndDelete({ _id: inviteId, projectId: project._id });
      if (!deleted) return res.status(404).json({ error: 'Invite not found' });
    } else if (type === 'link') {
      const deleted = await ProjectLinkInvite.findOneAndDelete({ _id: inviteId, projectId: project._id });
      if (!deleted) return res.status(404).json({ error: 'Invite link not found' });
    } else {
      return res.status(400).json({ error: 'Invalid invite type. Use ?type=email or ?type=link' });
    }

    res.json({ success: true, message: 'Invite revoked' });
  } catch (error) {
    console.error('[ProjectShare] Error revoking invite:', error);
    res.status(500).json({ error: 'Failed to revoke invite' });
  }
};

export const revokePreviewToken = async (req: Request, res: Response) => {
  try {
    const ctx = await getProjectAndCheckAccess(req, res, 'editor');
    if (!ctx) return;
    const { project } = ctx;
    const { tokenId } = req.params;

    const token = await ProjectShareToken.findOneAndUpdate(
      { tokenId, projectId: project._id, status: 'active' },
      { $set: { status: 'revoked' } }
    );
    if (!token) return res.status(404).json({ error: 'Preview token not found' });

    res.json({ success: true, message: 'Preview token revoked' });
  } catch (error) {
    console.error('[ProjectShare] Error revoking preview token:', error);
    res.status(500).json({ error: 'Failed to revoke preview token' });
  }
};

export async function updatePreviewToken(req: Request, res: Response) {
  const ctx = await getProjectAndCheckAccess(req, res, 'editor');
  if (!ctx) return;
  const { allowComments } = req.body ?? {};
  if (typeof allowComments !== 'boolean') return res.status(400).json({ error: 'Choose whether to allow comments.' });
  const token = await ProjectShareToken.findOneAndUpdate(
    { tokenId: req.params.tokenId, projectId: ctx.project._id, status: 'active', expiresAt: { $gt: new Date() } },
    { $set: { allowComments } },
  );
  if (!token) return res.status(404).json({ error: 'Preview link not found.' });
  return res.json({ success: true });
}

export const removeSharedUser = async (req: Request, res: Response) => {
  try {
    const ctx = await getProjectAndCheckAccess(req, res, 'editor');
    if (!ctx) return;
    const { project, userId: operatorId } = ctx;
    const { userId: targetUserId } = req.params;

    if (targetUserId === project.creatorId.toString()) {
      return res.status(400).json({ error: 'Cannot remove the project creator' });
    }
    if (targetUserId === operatorId) {
      return res.status(400).json({ error: 'Use the leave project endpoint to remove yourself' });
    }
    if (!project.sharedWith || !Array.isArray(project.sharedWith)) {
      return res.status(404).json({ error: 'No shared users' });
    }

    project.sharedWith = project.sharedWith.filter((s: any) => s.userId !== targetUserId);
    await project.save();
    res.json({ success: true, message: 'User access removed' });
  } catch (error) {
    console.error('[ProjectShare] Error removing shared user:', error);
    res.status(500).json({ error: 'Failed to remove user access' });
  }
};

export const updateSharedUserRole = async (req: Request, res: Response) => {
  try {
    const ctx = await getProjectAndCheckAccess(req, res, 'editor');
    if (!ctx) return;
    const { project } = ctx;
    const { userId: targetUserId } = req.params;
    const { role } = req.body;

    if (!['editor', 'viewer'].includes(role)) {
      return res.status(400).json({ error: 'Role must be editor or viewer' });
    }
    if (!project.sharedWith || !Array.isArray(project.sharedWith)) {
      return res.status(404).json({ error: 'User not found' });
    }

    const sharedEntry = project.sharedWith.find((s: any) => s.userId === targetUserId);
    if (!sharedEntry) return res.status(404).json({ error: 'User not found' });
    if (role === 'viewer' && sharedEntry.role !== 'viewer' && !await canAssignProjectViewer(project.workspaceId?.toString())) {
      return res.status(403).json({ error: PROJECT_VIEWER_PLAN_REQUIRED });
    }

    sharedEntry.role = role as 'editor' | 'viewer';
    await project.save();
    res.json({ success: true, message: 'Role updated' });
  } catch (error) {
    console.error('[ProjectShare] Error updating shared user role:', error);
    res.status(500).json({ error: 'Failed to update role' });
  }
};

export const updateSharedUserCreditLimit = async (req: Request, res: Response) => {
  try {
    const ctx = await getProjectAndCheckAccess(req, res, 'editor');
    if (!ctx) return;
    const { project } = ctx;
    const { userId: targetUserId } = req.params;
    const { creditLimit } = req.body;

    if (creditLimit !== null && creditLimit !== undefined && (
      typeof creditLimit !== 'number' ||
      !Number.isSafeInteger(creditLimit) ||
      creditLimit < 0 ||
      creditLimit > 1_000_000
    )) {
      return res.status(400).json({ error: 'Credit limit must be null or an integer between 0 and 1,000,000' });
    }

    if (!project.sharedWith || !Array.isArray(project.sharedWith)) {
      return res.status(404).json({ error: 'User not found' });
    }

    const sharedEntry = project.sharedWith.find((s: any) => s.userId === targetUserId);
    if (!sharedEntry) return res.status(404).json({ error: 'User not found' });

    sharedEntry.creditLimit = creditLimit === null || creditLimit === undefined ? undefined : creditLimit;
    await project.save();
    res.json({ success: true, message: 'Credit limit updated', creditLimit: sharedEntry.creditLimit });
  } catch (error) {
    console.error('[ProjectShare] Error updating collaborator credit limit:', error);
    res.status(500).json({ error: 'Failed to update credit limit' });
  }
};
