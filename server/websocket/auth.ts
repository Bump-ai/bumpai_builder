import jwt from 'jsonwebtoken';
import jwksClient from 'jwks-rsa';
import { auth0JwksUri, normalizeAuth0Issuer } from '../auth0Config.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import ProjectShareToken from '../models/ProjectShareToken.mongoose.js';
import { isLocalMode } from '../local/config.js';
import { verifyLocalAccessToken } from '../local/auth.js';

const client = jwksClient({
  cache: true,
  rateLimit: true,
  jwksRequestsPerMinute: 5,
  jwksUri: auth0JwksUri()
});

export function getKey(header: any, callback: any) {
  client.getSigningKey(header.kid, function (err, key) {
    if (err) {
      callback(err, null);
    } else {
      const signingKey = key?.getPublicKey();
      callback(null, signingKey);
    }
  });
}

export function authenticateToken(token: string): Promise<string> {
  if (isLocalMode()) {
    return Promise.resolve().then(() => verifyLocalAccessToken(token).sub);
  }
  return new Promise((resolve, reject) => {
    if (!token) return reject(new Error('Token missing'));

    jwt.verify(token, getKey, {
      audience: process.env.AUTH0_AUDIENCE,
      issuer: normalizeAuth0Issuer(),
      algorithms: ['RS256']
    }, (err: any, decoded: any) => {
      if (err) {
        return reject(err);
      }
      resolve(decoded.sub);
    });
  });
}

export async function authenticateShareToken(token: string): Promise<{
  projectId: string;
  aiProjectId: string;
  role: 'viewer';
} | null> {
  if (!token) return null;
  const secret = process.env.PROJECT_SHARE_SECRET;
  if (!secret) return null;

  let decoded: any;
  try {
    decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
  if (!decoded?.projectId || !decoded?.tokenId || decoded.role !== 'viewer') return null;

  const project = await ProjectMetadata.findOne({
    $or: [{ _id: decoded.projectId }, { aiProjectId: decoded.projectId }],
    status: { $ne: 'deleted' },
  }).select('_id aiProjectId').lean();
  if (!project) return null;

  const record = await ProjectShareToken.findOne({
    projectId: project._id,
    tokenId: decoded.tokenId,
    role: 'viewer',
    status: 'active',
    expiresAt: { $gt: new Date() },
  }).select('_id').lean();
  if (!record) return null;

  return { projectId: String(project._id), aiProjectId: String(project.aiProjectId), role: 'viewer' };
}
