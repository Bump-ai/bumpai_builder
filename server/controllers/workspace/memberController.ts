import { Request, Response } from 'express';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';
import { Profile } from '../../models/Profile.mongoose.js';

export const getWorkspaceMembers = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { workspaceId } = req.params;

    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership) return res.status(403).json({ error: 'Not a member of this workspace' });

    const members = await WorkspaceMember.find({ workspaceId }).lean();

    const userIds = members.map(m => m.userId);
    const profiles = await Profile.find({ auth0Id: { $in: userIds } })
      .select('auth0Id name email avatar username')
      .lean();
    const profileMap = new Map(profiles.map(p => [p.auth0Id, p]));

    const enrichedMembers = members.map(m => ({
      id: String(m._id),
      userId: m.userId,
      role: m.role,
      creditLimit: m.creditLimit ?? null,
      creditsConsumed: m.creditsConsumed ?? 0,
      joinedAt: m.joinedAt,
      profile: profileMap.get(m.userId) || null
    }));

    res.json({ success: true, data: enrichedMembers });
  } catch (error) {
    console.error('[WorkspaceController] Error fetching members:', error);
    res.status(500).json({ error: 'Failed to fetch members' });
  }
};

export const updateMemberRole = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const requesterId = req.userId as string;
    const { workspaceId, memberId } = req.params;
    const { role } = req.body;

    if (!['admin', 'editor', 'viewer'].includes(role)) {
      return res.status(400).json({ error: 'Invalid role. Must be admin, editor, or viewer.' });
    }

    const requesterMembership = await WorkspaceMember.findOne({ workspaceId, userId: requesterId });
    if (!requesterMembership || !['owner', 'admin'].includes(requesterMembership.role)) {
      return res.status(403).json({ error: 'Only owners and admins can change roles' });
    }

    const targetMembership = await WorkspaceMember.findOne({ workspaceId, userId: memberId });
    if (!targetMembership) return res.status(404).json({ error: 'Member not found' });
    if (targetMembership.role === 'owner') return res.status(400).json({ error: 'Cannot change the role of an owner' });
    if (targetMembership.userId === requesterId && requesterMembership.role !== 'owner') {
      return res.status(400).json({ error: 'Admins cannot change their own role' });
    }

    targetMembership.role = role as any;
    await targetMembership.save();

    console.log(`[WorkspaceController] Updated role for member ${memberId} in workspace ${workspaceId} to ${role}`);
    res.json({ success: true, message: 'Role updated successfully' });
  } catch (error) {
    console.error('[WorkspaceController] Error updating role:', error);
    res.status(500).json({ error: 'Failed to update role' });
  }
};

export const updateMemberCreditLimit = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const requesterId = req.userId as string;
    const { workspaceId, memberId } = req.params;
    const { creditLimit } = req.body;

    if (creditLimit !== null && (
      typeof creditLimit !== 'number' ||
      !Number.isSafeInteger(creditLimit) ||
      creditLimit < 0 ||
      creditLimit > 1_000_000
    )) {
      return res.status(400).json({ error: 'Credit limit must be null or an integer between 0 and 1,000,000' });
    }

    const requesterMembership = await WorkspaceMember.findOne({ workspaceId, userId: requesterId });
    if (!requesterMembership || !['owner', 'admin'].includes(requesterMembership.role)) {
      return res.status(403).json({ error: 'Only owners and admins can update credit limits' });
    }

    const targetMembership = await WorkspaceMember.findOne({ workspaceId, userId: memberId });
    if (!targetMembership) return res.status(404).json({ error: 'Member not found' });
    if (targetMembership.userId === requesterId) return res.status(400).json({ error: 'Cannot update your own credit limit' });

    targetMembership.creditLimit = creditLimit === null ? undefined : creditLimit;
    await targetMembership.save();

    console.log(`[WorkspaceController] Updated credit limit for member ${memberId} in workspace ${workspaceId}: ${creditLimit === null ? 'unlimited' : creditLimit}`);
    res.json({ success: true, message: 'Credit limit updated successfully' });
  } catch (error) {
    console.error('[WorkspaceController] Error updating credit limit:', error);
    res.status(500).json({ error: 'Failed to update credit limit' });
  }
};

export const removeMember = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const requesterId = req.userId as string;
    const { workspaceId, memberId } = req.params;

    const requesterMembership = await WorkspaceMember.findOne({ workspaceId, userId: requesterId });
    if (!requesterMembership || !['owner', 'admin'].includes(requesterMembership.role)) {
      return res.status(403).json({ error: 'Only owners and admins can remove members' });
    }

    const targetMembership = await WorkspaceMember.findOne({ workspaceId, userId: memberId });
    if (!targetMembership) return res.status(404).json({ error: 'Member not found' });
    if (targetMembership.userId === requesterId) return res.status(400).json({ error: 'Cannot remove yourself' });
    if (targetMembership.role === 'owner' && requesterMembership.role !== 'owner') {
      return res.status(403).json({ error: 'Only owners can remove other owners' });
    }

    await WorkspaceMember.deleteOne({ _id: targetMembership._id });
    console.log(`[WorkspaceController] Removed member ${memberId} from workspace ${workspaceId}`);
    res.json({ success: true, message: 'Member removed successfully' });
  } catch (error) {
    console.error('[WorkspaceController] Error removing member:', error);
    res.status(500).json({ error: 'Failed to remove member' });
  }
};
