import { createHmac } from 'node:crypto';
import jwt from 'jsonwebtoken';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import ProjectShareToken from '../models/ProjectShareToken.mongoose.js';
import Workspace from '../models/Workspace.mongoose.js';
import { localPreviewUrl } from '../local/contentUrls.js';
import { isLocalMode } from '../local/config.js';
import { getAppOrigin } from '../utils/appOrigin.js';
import { getRuntimeSetting } from '../utils/runtimeStorageConfig.js';

export function sharedPreviewLink(projectId: string, token: string) {
  const origin = isLocalMode() ? localPreviewUrl(projectId) :
    'https://proj-' + projectId + '.' + getRuntimeSetting('PREVIEW_DOMAIN', 'devsites.example.com');
  const url = new URL(origin);
  url.searchParams.set('token', token);
  return url.toString();
}

export function signPreviewShare(projectId: string, tokenId: string, expiresAt: Date, secret: string) {
  return jwt.sign({ projectId, tokenId, role: 'viewer', exp: Math.floor(expiresAt.getTime() / 1000) }, secret, { algorithm: 'HS256', noTimestamp: true });
}

export function previewSharePage(token: string) {
  return new URL('/preview-share#' + token, getAppOrigin()).toString();
}

export async function openPreviewShare(token: string) {
  const secret = process.env.PROJECT_SHARE_SECRET;
  if (!secret || token.length > 2048) return null;
  let claims;
  try { claims = jwt.verify(token, secret, { algorithms: ['HS256'] }); } catch { return null; }
  if (typeof claims === 'string' || claims.role !== 'viewer' || typeof claims.projectId !== 'string' ||
      !/^[a-f0-9]{24}$/i.test(claims.projectId) || typeof claims.tokenId !== 'string') return null;
  const project = await ProjectMetadata.findOne({ aiProjectId: claims.projectId, status: { $ne: 'deleted' } }).lean();
  if (!project) return null;
  const share = await ProjectShareToken.findOne({
    projectId: project._id, tokenId: claims.tokenId, status: 'active', expiresAt: { $gt: new Date() },
  }).lean();
  if (!share) return null;
  if (project.workspaceId && await Workspace.exists({ _id: project.workspaceId, allowPublicPreviewLinks: false })) return null;
  return { project, share, secret };
}

export function previewGuestId(secret: string, tokenId: string, guest: string) {
  return 'preview-guest:' + createHmac('sha256', secret).update(tokenId + ':' + guest).digest('hex');
}
