// File: server/controllers/workspace/workspacePublicController.ts
import Workspace from '../../models/Workspace.mongoose.js';
import WorkspaceMember from '../../models/WorkspaceMember.mongoose.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';

export const getPublicWorkspace = async (req: any, res: any): Promise<void> => {
  try {
    const { handle } = req.params;

    if (!handle) {
      res.status(400).json({ success: false, error: 'Handle is required' });
      return;
    }

    const workspace = await Workspace.findOne({ handle }).select('name handle avatar banner bio location socials customLinks showcaseProjects profileVisibility');

    if (!workspace) {
      res.status(404).json({ success: false, error: 'Workspace not found' });
      return;
    }

    if (workspace.profileVisibility === 'private') {
      const viewerAuth0Id = req.userId || req.user?.sub;
      if (viewerAuth0Id) {
        const membership = await WorkspaceMember.findOne({ userId: viewerAuth0Id, workspaceId: workspace._id });
        if (!membership) {
          res.status(403).json({ success: false, error: 'Workspace is private', isPrivate: true });
          return;
        }
      } else {
        res.status(403).json({ success: false, error: 'Workspace is private', isPrivate: true });
        return;
      }
    }

    const membership = req.userId
      ? await WorkspaceMember.findOne({ userId: req.userId, workspaceId: workspace._id })
      : null;

    const isMember = !!membership;
    const memberRole = membership?.role || null;

    const showcaseProjectIds = (workspace.showcaseProjects || []).map((p: any) => p.projectId);

    const showcaseProjects = await ProjectMetadata.find({
      _id: { $in: showcaseProjectIds }, workspaceId: workspace._id, status: 'active',
      publishVisibility: 'public',
      lastPublishedAt: { $exists: true, $ne: null },
      publishedUrl: { $exists: true, $nin: [null, ''] },
    })
      .select('aiProjectId name screenshotUrl publishedUrl lastPublishedAt createdAt updatedAt')
      .lean();

    const orderedProjects = showcaseProjectIds.map((id: string) => {
      const project = showcaseProjects.find((p: any) => p._id.toString() === id || p.aiProjectId === id);
      if (!project) return null;
      return {
        id: project._id.toString(),
        name: project.name,
        screenshotUrl: `/api/projects/screenshot/${project.aiProjectId}`,
        liveUrl: project.publishedUrl || '',
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        lastPublishedAt: project.lastPublishedAt,
      };
    }).filter(Boolean);

    res.status(200).json({
      success: true,
      data: {
        ...workspace.toObject(),
        isMember,
        memberRole,
        showcaseProjects: orderedProjects,
      },
    });
  } catch (error) {
    console.error('Error fetching public workspace:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch workspace' });
  }
};

export const getWorkspaceShowcase = async (req: any, res: any): Promise<void> => {
  try {
    const { handle } = req.params;

    const workspace = await Workspace.findOne({ handle }).select('showcaseProjects profileVisibility');
    if (!workspace) {
      res.status(404).json({ success: false, error: 'Workspace not found' });
      return;
    }

    if (workspace.profileVisibility === 'private') {
      const viewerAuth0Id = req.userId || req.user?.sub;
      const membership = viewerAuth0Id
        ? await WorkspaceMember.findOne({ userId: viewerAuth0Id, workspaceId: workspace._id }).select('_id').lean()
        : null;
      if (!membership) {
        res.status(403).json({ success: false, error: 'Workspace is private', isPrivate: true });
        return;
      }
    }

    const showcaseProjectIds = (workspace.showcaseProjects || []).map((p: any) => p.projectId);
    const showcaseProjects = await ProjectMetadata.find({
      _id: { $in: showcaseProjectIds }, workspaceId: workspace._id, status: 'active',
      publishVisibility: 'public',
      lastPublishedAt: { $exists: true, $ne: null },
      publishedUrl: { $exists: true, $nin: [null, ''] },
    })
      .select('aiProjectId name screenshotUrl publishedUrl lastPublishedAt createdAt updatedAt')
      .lean();

    const orderedProjects = showcaseProjectIds.map((id: string) => {
      const project = showcaseProjects.find((p: any) => p._id.toString() === id || p.aiProjectId === id);
      if (!project) return null;
      return {
        id: project._id.toString(),
        name: project.name,
        screenshotUrl: `/api/projects/screenshot/${project.aiProjectId}`,
        liveUrl: project.publishedUrl || '',
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        lastPublishedAt: project.lastPublishedAt,
      };
    }).filter(Boolean);

    res.status(200).json({ success: true, data: orderedProjects });
  } catch (error) {
    console.error('Error fetching workspace showcase:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch workspace showcase' });
  }
};
