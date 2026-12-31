// File: server/middleware/rateLimiting.ts
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { Request } from 'express';
import { RedisRateLimitStore, supportTicketRateLimitStore } from './RedisRateLimitStore.js';
import { isLocalMode } from '../local/config.js';

// Helper to get key for rate limiting
const getKeyGenerator = (req: Request): string => {
  // @ts-ignore
  if (req.userId) {
    // @ts-ignore
    return req.userId; // Use authenticated user ID if available
  }
  
  if (!req.ip) {
    return 'unknown-ip';
  }

  return ipKeyGenerator(req.ip);
};

// Rate limit for AI generation requests (applied in websocket.ts)
export const aiGenerationLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10, // 10 AI requests per minute per user
  message: {
    error: 'Too many AI requests',
    message: 'Please wait a minute before making more AI requests.',
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: getKeyGenerator,
});

// Rate limit for project creation
export const projectCreationLimiter = rateLimit({
  store: process.env.BUMPAI_ENVIRONMENT === 'prod' && process.env.REDIS_URI
    ? new RedisRateLimitStore(process.env.REDIS_URI, 'rate-limit:project-creation:')
    : undefined,
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: isLocalMode() ? 100 : 5, // Allow repeated local acceptance runs and development iterations.
  message: {
    error: 'Too many projects created',
    message: 'You have created too many projects. Please wait before creating more.'
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: getKeyGenerator,
});

// Rate limit for file operations
export const fileOperationLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 100, // 100 file operations per minute per user
  message: {
    error: 'File operation limit exceeded',
    message: 'You are performing too many file operations. Please wait.'
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: getKeyGenerator,
});

// Protect support staff from accidental double-clicks, abusive scripts, and spam.
export const supportTicketCreationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  store: supportTicketRateLimitStore(),
  passOnStoreError: true,
  message: {
    error: 'Too many support tickets',
    message: 'You have submitted several tickets recently. Please wait before creating another.'
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: getKeyGenerator,
});
