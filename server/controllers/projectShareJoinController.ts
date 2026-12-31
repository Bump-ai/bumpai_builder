import { Request, Response } from 'express';
import { linkedConnectionsAllow, sharingRestriction } from '../services/connectionSharing.js';
import ProjectInvite from '../models/ProjectInvite.mongoose.js';
import ProjectLinkInvite from '../models/ProjectLinkInvite.mongoose.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { Profile } from '../models/Profile.mongoose.js';
import { canAssignProjectViewer, PROJECT_VIEWER_PLAN_REQUIRED } from '../billing/entitlements.js';

export const joinProject = async (req: Request, res: Response) => {
  try {
    const { token } = req.body;
    if (!token) return res.status(400).json({ error: 'Token is required' });

    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    let linkInvite = await ProjectLinkInvite.findOne({ token, expiresAt: { $gt: new Date() } });
    let emailInvite = null;
    if (!linkInvite) {
      emailInvite = await ProjectInvite.findOne({ token, status: 'pending', expiresAt: { $gt: new Date() } });
    }

    if (!linkInvite && !emailInvite) {
      return res.status(400).json({ error: 'Invalid or expired invitation' });
    }

    const existingProfile = await Profile.findOne({ auth0Id: userId }).select('email').lean();
    const authenticatedEmail = (existingProfile?.email || req.userEmail || '').trim().toLowerCase();
    if (emailInvite && (!authenticatedEmail || authenticatedEmail !== emailInvite.email.trim().toLowerCase())) {
      return res.status(403).json({ error: 'This invitation was issued to a different email address' });
    }

    const invite = linkInvite || emailInvite;
    const projectId = invite!.projectId;
    const role = invite!.role;

    const project = await ProjectMetadata.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (project.status === 'deleted') return res.status(404).json({ error: 'Project not found' });

    if (!await linkedConnectionsAllow(project, userId)) return res.status(403).json({ error: sharingRestriction });
    const alreadyShared = (project.sharedWith || []).some((s: any) => s.userId === userId);
    if (!alreadyShared && role === 'viewer' && !await canAssignProjectViewer(project.workspaceId?.toString())) {
      return res.status(403).json({ error: PROJECT_VIEWER_PLAN_REQUIRED });
    }

    let userProfile = await Profile.findOne({ auth0Id: userId });
    if (!userProfile) {
      userProfile = await Profile.create({
        auth0Id: userId,
        name: userId.split('|').pop() || userId,
        email: authenticatedEmail || `${userId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 40)}@placeholder.email`,
        avatar: ''
      });
    }

    if (!alreadyShared) {
      await ProjectMetadata.updateOne(
        { _id: project._id },
        { $addToSet: { sharedWith: { userId, role, addedAt: new Date() } } }
      );
    }

    if (emailInvite) await ProjectInvite.findByIdAndDelete(emailInvite._id);
    if (linkInvite) await ProjectLinkInvite.findByIdAndDelete(linkInvite._id);

    res.json({ success: true, message: 'Successfully joined project', projectId, projectName: project.name });
  } catch (error) {
    console.error('[ProjectShare] Error joining project:', error);
    res.status(500).json({ error: 'Failed to join project' });
  }
};

export const leaveProject = async (req: Request, res: Response) => {
  try {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { projectId } = req.params;
    if (!projectId) return res.status(400).json({ error: 'Project ID is required' });

    const project = await ProjectMetadata.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    if (project.creatorId.toString() === userId) {
      return res.status(400).json({ error: 'Project creator cannot leave. Transfer ownership or delete the project instead.' });
    }

    if (!project.sharedWith || !Array.isArray(project.sharedWith)) {
      return res.status(404).json({ error: 'You are not a member of this project' });
    }

    const wasMember = project.sharedWith.some((s: any) => s.userId === userId);
    if (!wasMember) {
      return res.status(404).json({ error: 'You are not a shared member of this project' });
    }

    project.sharedWith = project.sharedWith.filter((s: any) => s.userId !== userId);
    await project.save();

    res.json({ success: true, message: 'You have left the project' });
  } catch (error) {
    console.error('[ProjectShare] Error leaving project:', error);
    res.status(500).json({ error: 'Failed to leave project' });
  }
};
