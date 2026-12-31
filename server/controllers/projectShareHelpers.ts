import { Request, Response } from 'express';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { checkProjectAccess } from '../utils/workspaceUtils.js';
import { Profile } from '../models/Profile.mongoose.js';

export const SHARE_TOKEN_EXPIRY_DAYS = 7;
export const INVITE_EXPIRY_DAYS = 7;

import { Resend } from 'resend';

let resendClient: Resend | null = null;
export function getResendClient(): Resend | null {
  if (!resendClient && process.env.RESEND_API_KEY) {
    console.log('[ProjectShare] Initializing Resend client...');
    resendClient = new Resend(process.env.RESEND_API_KEY);
  }
  if (!resendClient) {
    console.warn('[ProjectShare] Resend client not available. RESEND_API_KEY:', process.env.RESEND_API_KEY ? 'SET (but may be invalid)' : 'NOT SET');
  }
  return resendClient;
}

export async function getProjectAndCheckAccess(req: Request, res: Response, minRole: 'editor' | 'viewer' = 'viewer') {
  const projectId = req.params.projectId || req.body.projectId;
  if (!projectId) return null;

  const project = await ProjectMetadata.findOne({
    $or: [{ _id: projectId }, { aiProjectId: projectId }]
  }).select('+agentSecret');
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return null;
  }

  let userId: string | undefined = req.userId;
  let role: string = 'none';

  if (req.shareTokenProjectId && req.shareTokenProjectId === String(project._id)) {
    userId = undefined;
    role = req.shareTokenRole || 'viewer';
  } else if (userId) {
    const access = await checkProjectAccess(project, userId);
    role = access.role;
    if (!access.hasAccess) {
      res.status(404).json({ error: 'Project not found' });
      return null;
    }
  } else {
    res.status(401).json({ error: 'Authentication required' });
    return null;
  }

  if (minRole === 'editor' && role === 'viewer') {
    res.status(403).json({ error: 'Editors or higher required' });
    return null;
  }

  return { project, userId, role };
}

export async function enrichProfile(userId: string) {
  const profile = await Profile.findOne({ auth0Id: userId }).lean();
  return profile
    ? { userId, name: profile.name, email: profile.email, picture: profile.avatar }
    : { userId, name: userId, email: '', picture: '' };
}
