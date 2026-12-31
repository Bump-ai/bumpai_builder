// File: server/middleware/optionalAuth.ts
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import jwksRsa from 'jwks-rsa';
import { auth0JwksUri, normalizeAuth0Issuer } from '../auth0Config.js';
import { isLocalMode } from '../local/config.js';
import { verifyLocalAccessToken } from '../local/auth.js';

const issuerBaseUrl = normalizeAuth0Issuer();
const audience = process.env.AUTH0_AUDIENCE;

const client = jwksRsa({
  cache: true,
  rateLimit: true,
  jwksRequestsPerMinute: 5,
  jwksUri: auth0JwksUri(),
});

const getSigningKey = (header: any, callback: any) => {
  client.getSigningKey(header.kid, (err, key) => {
    if (err) return callback(err);
    callback(null, key!.getPublicKey());
  });
};

export function optionalAuth(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.startsWith('Bearer ')
    ? authHeader.split(' ')[1]
    : undefined;

  if (!token) return next();

  if (isLocalMode()) {
    try {
      const claims = verifyLocalAccessToken(token);
      req.auth = claims;
      req.userId = claims.sub;
      req.userEmail = claims.email;
    } catch { /* Optional authentication retains anonymous access on invalid tokens. */ }
    return next();
  }

  jwt.verify(token, getSigningKey, { audience, issuer: issuerBaseUrl, algorithms: ['RS256'] }, (err, decoded) => {
    if (!err && decoded && typeof decoded === 'object') {
      req.auth = decoded as any;
      req.userId = decoded.sub;
      req.userEmail = decoded.email;
    }
    next();
  });
}
