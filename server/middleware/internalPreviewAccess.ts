import { Request, Response, NextFunction } from 'express';
import * as cookie from 'cookie';
import jwt, { JwtPayload } from 'jsonwebtoken';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import ProjectShareToken from '../models/ProjectShareToken.mongoose.js';
import { attachUser, requireAuth } from './auth.js';

function tokenFromRequest(req: Request): string | null {
  const queryToken = typeof req.query.token === 'string' ? req.query.token : null;
  if (queryToken) return queryToken;

  if (!req.headers.cookie) return null;
  const cookies = cookie.parseCookie(req.headers.cookie);
  return cookies[`preview_token_${req.params.projectId}`] || null;
}

function decodedPayload(token: string): JwtPayload | null {
  try {
    const decoded = jwt.decode(token);
    return decoded && typeof decoded === 'object' ? decoded : null;
  } catch {
    return null;
  }
}

async function authorizeSharePreview(
  req: Request,
  token: string,
  payload: JwtPayload,
): Promise<boolean> {
  if (typeof payload.tokenId !== 'string' || typeof payload.projectId !== 'string') {
    return false;
  }

  const secret = process.env.PROJECT_SHARE_SECRET;
  if (!secret) return false;

  let verified: JwtPayload;
  try {
    verified = jwt.verify(token, secret, { algorithms: ['HS256'] }) as JwtPayload;
  } catch {
    return false;
  }

  const project = await ProjectMetadata.findOne({
    $or: [{ _id: req.params.projectId }, { aiProjectId: req.params.projectId }],
    status: { $ne: 'deleted' },
  }).select('_id aiProjectId').lean();
  if (!project) return false;

  const tokenProjectId = String(verified.projectId || '');
  const routeProjectId = String(project._id);
  const aiProjectId = String(project.aiProjectId);
  if (tokenProjectId !== routeProjectId && tokenProjectId !== aiProjectId) {
    return false;
  }

  const shareRecord = await ProjectShareToken.findOne({
    projectId: project._id,
    tokenId: verified.tokenId,
    status: 'active',
    expiresAt: { $gt: new Date() },
  }).lean();
  if (!shareRecord) return false;

  req.shareTokenRole = 'viewer';
  req.shareTokenProjectId = Array.isArray(req.params.projectId)
    ? req.params.projectId[0]
    : req.params.projectId;
  return true;
}

/**
 * Builder previews live on a separate preview domain, so they cannot rely on
 * the main application's session cookie. The first iframe request carries
 * either an Auth0 access token or an explicit preview-share token; subsequent
 * asset requests use the host-only, partitioned cookie set by the controller.
 */
export async function authorizeInternalPreview(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const token = tokenFromRequest(req);
    const payload = token ? decodedPayload(token) : null;

    if (token && payload && typeof payload.tokenId === 'string') {
      if (await authorizeSharePreview(req, token, payload)) return next();
      return res.status(401).json({ error: 'Invalid or expired preview token' });
    }

    // Auth0 preview credentials are allowed here only. Adapt the explicitly
    // project-scoped query/cookie token into the standard bearer channel used
    // by requireAuth without enabling URL tokens on every API endpoint.
    if (token && !req.headers.authorization) {
      req.headers.authorization = `Bearer ${token}`;
    }

    return requireAuth(req, res, (error?: unknown) => {
      if (error) return next(error);
      return attachUser(req, res, next);
    });
  } catch (error) {
    console.error('[InternalPreviewAccess] Failed to authorize preview:', error);
    return res.status(401).json({ error: 'Preview access denied' });
  }
}
