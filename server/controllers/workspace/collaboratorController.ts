import { Request, Response } from 'express';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import ProjectInvite from '../../models/ProjectInvite.mongoose.js';
import { Profile } from '../../models/Profile.mongoose.js';

export const getWorkspaceCollaborators = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { workspaceId } = req.params;

    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership) return res.status(403).json({ error: 'Not a member of this workspace' });

    const projects = await ProjectMetadata.find({ workspaceId }).select('_id aiProjectId name sharedWith');

    const collaboratorMap = new Map<string, { userId: string; role: string; projectCount: number; projectIds: string[]; projectNames: string[]; creditLimits: Record<string, number | undefined> }>();

    for (const project of projects) {
      if (project.sharedWith && Array.isArray(project.sharedWith)) {
        for (const entry of project.sharedWith) {
          const existing = collaboratorMap.get(entry.userId);
          if (existing) {
            existing.projectCount++;
            existing.projectIds.push(project._id.toString());
            existing.projectNames.push(project.name || 'Untitled');
            existing.creditLimits[project._id.toString()] = entry.creditLimit;
          } else {
            collaboratorMap.set(entry.userId, {
              userId: entry.userId,
              role: entry.role,
              projectCount: 1,
              projectIds: [project._id.toString()],
              projectNames: [project.name || 'Untitled'],
              creditLimits: { [project._id.toString()]: entry.creditLimit }
            });
          }
        }
      }
    }

    const collaboratorIds = Array.from(collaboratorMap.keys());
    const profiles = await Profile.find({ auth0Id: { $in: collaboratorIds } }).lean();
    const profileMap = new Map(profiles.map(p => [p.auth0Id, p]));

    const collaborators = Array.from(collaboratorMap.values()).map(c => ({
      ...c,
      name: profileMap.get(c.userId)?.name || c.userId,
      email: profileMap.get(c.userId)?.email || '',
      picture: profileMap.get(c.userId)?.avatar || null
    }));

    res.json({ success: true, data: collaborators });
  } catch (error) {
    console.error('[WorkspaceController] Error fetching collaborators:', error);
    res.status(500).json({ error: 'Failed to fetch collaborators' });
  }
};

export const getWorkspaceProjectInvites = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { workspaceId } = req.params;

    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership) return res.status(403).json({ error: 'Not a member of this workspace' });

    const projects = await ProjectMetadata.find({ workspaceId }).select('_id aiProjectId name');
    const projectIds = projects.map(p => p._id);
    const projectMap = new Map(projects.map(p => [p._id.toString(), { name: p.name || 'Untitled', aiProjectId: p.aiProjectId }]));

    const invites = await ProjectInvite.find({
      projectId: { $in: projectIds },
      status: 'pending',
      expiresAt: { $gt: new Date() }
    }).lean();

    const enrichedInvites = invites.map(invite => {
      const projectInfo = projectMap.get(invite.projectId.toString());
      return {
        _id: invite._id,
        email: invite.email,
        role: invite.role,
        projectId: invite.projectId,
        aiProjectId: projectInfo?.aiProjectId,
        projectName: projectInfo?.name || 'Untitled',
        expiresAt: invite.expiresAt,
        createdAt: invite.createdAt
      };
    });

    res.json({ success: true, data: enrichedInvites });
  } catch (error) {
    console.error('[WorkspaceController] Error fetching project invites:', error);
    res.status(500).json({ error: 'Failed to fetch project invites' });
  }
};

export const getWorkspaceCreators = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const userId = req.userId as string;
    const { workspaceId } = req.params;

    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const membership = await WorkspaceMember.findOne({ workspaceId, userId });
    if (!membership) return res.status(403).json({ error: 'Not a member of this workspace' });

    const projects = await ProjectMetadata.find({ workspaceId }).select('creatorId').lean();
    const creatorMap = new Map<string, number>();
    for (const p of projects) {
      creatorMap.set(p.creatorId, (creatorMap.get(p.creatorId) || 0) + 1);
    }

    const creatorIds = Array.from(creatorMap.keys());
    const profiles = await Profile.find({ auth0Id: { $in: creatorIds } }).lean();
    const profileMap = new Map(profiles.map(p => [p.auth0Id, p]));

    const creators = Array.from(creatorMap.entries()).map(([auth0Id, projectCount]) => {
      const profile = profileMap.get(auth0Id);
      return {
        id: auth0Id,
        userId: auth0Id,
        name: profile?.name || auth0Id,
        email: profile?.email || '',
        avatar: profile?.avatar || undefined,
        username: profile?.username || null,
        projectCount
      };
    });

    creators.sort((a, b) => b.projectCount - a.projectCount);

    res.json({ success: true, data: creators });
  } catch (error) {
    console.error('[WorkspaceController] Error fetching creators:', error);
    res.status(500).json({ error: 'Failed to fetch creators' });
  }
};
