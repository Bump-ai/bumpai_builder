// File: server/middleware/auth.ts
import { Request, Response, NextFunction } from 'express';
import { expressjwt, GetVerificationKey } from 'express-jwt';
import jwksRsa from 'jwks-rsa';
import { auth0JwksUri, normalizeAuth0Issuer } from '../auth0Config.js';
import { isLocalMode } from '../local/config.js';
import { verifyLocalAccessToken } from '../local/auth.js';

// Extend Express Request type
declare global {
  namespace Express {
    interface Request {
      userId?: string;
      userEmail?: string;
      auth?: {
        sub: string;
        email?: string;
        permissions?: string[];
        [claim: string]: unknown;
      };
    }
  }
}

const isPrewarm = process.env.ROLE === 'prewarm_worker';

// 1. Prepare configuration values
const issuerBaseUrl = normalizeAuth0Issuer();
const audience = process.env.AUTH0_AUDIENCE;

if (!isPrewarm) {
  // 2. Debug logs (Check your server console on startup to see these!)
  console.log('--- Auth Middleware Configuration ---');
  console.log('Issuer:', issuerBaseUrl);
  console.log('Audience:', audience);
  console.log('JWKS URI:', auth0JwksUri());
  console.log('-------------------------------------');
}

/**
 * Middleware to verify a JWT token from Auth0.
 * This expects an "Authorization: Bearer <token>" header.
 */
const requireLocalAuth = (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = req.headers.authorization?.match(/^Bearer ([^\s]+)$/)?.[1];
    if (!token) return res.status(401).json({ error: 'Authentication required' });
    req.auth = verifyLocalAccessToken(token);
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired access token' });
  }
};

export const requireAuth = isLocalMode() ? requireLocalAuth : isPrewarm ? (req: Request, res: Response, next: NextFunction) => next() : expressjwt({
  secret: jwksRsa.expressJwtSecret({
    cache: true,
    rateLimit: true,
    jwksRequestsPerMinute: 5,
    // ✅ FIX: Use the normalized URL. 
    // This guarantees "https://domain.com/" + ".well-known..."
    jwksUri: auth0JwksUri()
  }) as GetVerificationKey,

  // Validate the audience and issuer.
  audience: audience,
  issuer: issuerBaseUrl, // Auth0 tokens standardly have a trailing slash in 'iss'
  algorithms: ['RS256'],

  // Bearer tokens are accepted only from the Authorization header. Query
  // strings and cookies are intentionally scoped to the internal-preview
  // middleware so credentials cannot leak through arbitrary API URLs.
  credentialsRequired: true,
  getToken: (req: Request) => {
    if (req.headers.authorization && req.headers.authorization.split(' ')[0] === 'Bearer') {
      const token = req.headers.authorization.split(' ')[1];
      return token;
    }
    return undefined;
  }});

/**
 * Middleware to run *after* requireAuth.
 * It extracts the 'sub' (subject) from the validated token
 * and attaches it to req.userId for our controllers to use.
 */
export function attachUser(req: Request, res: Response, next: NextFunction) {
  if (req.auth) {
    req.userId = req.auth.sub; // 'sub' is the standard Auth0 User ID
    req.userEmail = req.auth.email;
  } else {
    console.warn(`[Auth Middleware] ❌ req.auth is UNDEFINED. Token validation likely failed for: ${req.url}\n`);
  }
  next();
}

/**
 * Middleware to block deleted user accounts.
 * Must be used AFTER requireAuth and attachUser.
 */
export async function requireActiveAccount(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.userId;
    if (!userId) return next();

    const { Profile } = await import('../models/Profile.mongoose.js');
    const profile = await Profile.findOne({ auth0Id: userId }).select('deletedAt').lean();

    if (profile?.deletedAt) {
      return res.status(403).json({ error: 'Account has been deleted', code: 'ACCOUNT_DELETED' });
    }

    next();
  } catch (error) {
    console.error('[Auth] Error checking account status:', error);
    return res.status(503).json({ error: 'Unable to verify account status' });
  }
}
