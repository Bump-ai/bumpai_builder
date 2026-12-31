import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import ProjectShareToken from '../models/ProjectShareToken.mongoose.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';

declare global {
  namespace Express {
    interface Request {
      shareTokenRole?: 'viewer';
      shareTokenProjectId?: string;
    }
  }
}

export async function validateShareToken(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const shareToken = req.query.share_token as string;

    if (!shareToken) {
      return next();
    }

    const secret = process.env.PROJECT_SHARE_SECRET;
    if (!secret) {
      console.error('[validateShareToken] PROJECT_SHARE_SECRET not configured');
      return next();
    }

    let decoded: any;
    try {
      decoded = jwt.verify(shareToken, secret, { algorithms: ['HS256'] });
    } catch {
      return next();
    }

    if (!decoded || !decoded.projectId || !decoded.tokenId) {
      return next();
    }

    const project = await ProjectMetadata.findOne({
      $or: [{ _id: decoded.projectId }, { aiProjectId: decoded.projectId }],
      status: { $ne: 'deleted' },
    }).select('_id').lean();
    if (!project) return next();

    const shareRecord = await ProjectShareToken.findOne({
      tokenId: decoded.tokenId,
      projectId: project._id,
      status: 'active',
      expiresAt: { $gt: new Date() }
    });

    if (!shareRecord) {
      return next();
    }

    req.shareTokenRole = 'viewer';
    req.shareTokenProjectId = String(project._id);

    next();
  } catch (error) {
    console.error('[validateShareToken] Error:', error);
    next();
  }
}
