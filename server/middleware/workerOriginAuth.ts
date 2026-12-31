import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import Redis from 'ioredis';

const MAX_CLOCK_SKEW_SECONDS = 60;
const REPLAY_TTL_SECONDS = 120;
let replayClient: Redis | undefined;

function requiredSigningKey(): string {
  const key = process.env.WORKER_INTERNAL_SIGNING_SECRET;
  if (!key || key.length < 32) throw new Error('WORKER_INTERNAL_SIGNING_SECRET must contain at least 32 characters');
  return key;
}

function environment(): string {
  const value = (process.env.BUMPAI_ENVIRONMENT || '').toLowerCase();
  if (value !== 'dev' && value !== 'prod') throw new Error('BUMPAI_ENVIRONMENT must be dev or prod');
  return value;
}

function rfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function canonicalQuery(searchParams: URLSearchParams): string {
  return [...searchParams.entries()]
    .sort(([leftKey, leftValue], [rightKey, rightValue]) => leftKey.localeCompare(rightKey) || leftValue.localeCompare(rightValue))
    .map(([key, value]) => `${rfc3986(key)}=${rfc3986(value)}`)
    .join('&');
}

export function workerCanonicalRequest(input: {
  method: string;
  path: string;
  query: string;
  contentHash: string;
  timestamp: string;
  nonce: string;
  environment: string;
}): string {
  return [
    input.method.toUpperCase(),
    input.path,
    input.query,
    input.contentHash,
    input.timestamp,
    input.nonce,
    input.environment
  ].join('\n');
}

function safeEqualBase64Url(left: string, right: string): boolean {
  if (!/^[A-Za-z0-9_-]{43}$/.test(left) || !/^[A-Za-z0-9_-]{43}$/.test(right)) return false;
  const leftBytes = Buffer.from(left, 'base64url');
  const rightBytes = Buffer.from(right, 'base64url');
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

async function consumeNonce(environmentName: string, nonce: string): Promise<boolean> {
  const redisUri = process.env.REDIS_URI;
  if (!redisUri) throw new Error('REDIS_URI is required for Worker replay protection');
  replayClient ||= new Redis(redisUri, { lazyConnect: true, maxRetriesPerRequest: 1, enableOfflineQueue: false });
  if (replayClient.status === 'wait') await replayClient.connect();
  const result = await replayClient.set(`worker-origin:${environmentName}:${nonce}`, '1', 'EX', REPLAY_TTL_SECONDS, 'NX');
  return result === 'OK';
}

export async function requireWorkerOriginSignature(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const configuredEnvironment = environment();
    const suppliedEnvironment = req.get('x-bump-environment') || '';
    const timestamp = req.get('x-bump-timestamp') || '';
    const nonce = req.get('x-bump-nonce') || '';
    const signature = req.get('x-bump-signature') || '';
    const contentHash = req.get('x-bump-content-sha256') || '';
    if (suppliedEnvironment !== configuredEnvironment || !/^\d{10}$/.test(timestamp) || !/^[A-Za-z0-9_-]{32,128}$/.test(nonce)) {
      res.status(401).json({ error: 'Unauthorized origin request' });
      return;
    }
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSeconds - Number(timestamp)) > MAX_CLOCK_SKEW_SECONDS) {
      res.status(401).json({ error: 'Unauthorized origin request' });
      return;
    }
    const expectedHash = createHash('sha256').update(Buffer.isBuffer(req.body) ? req.body : '').digest('hex');
    if (contentHash !== expectedHash || (req.method === 'POST' && !Buffer.isBuffer(req.body))) {
      res.status(401).json({ error: 'Unauthorized origin request' });
      return;
    }

    const parsed = new URL(req.originalUrl, 'http://internal');
    const canonical = workerCanonicalRequest({
      method: req.method,
      path: parsed.pathname,
      query: canonicalQuery(parsed.searchParams),
      contentHash,
      timestamp,
      nonce,
      environment: suppliedEnvironment
    });
    const expected = createHmac('sha256', requiredSigningKey()).update(canonical).digest('base64url');
    if (!safeEqualBase64Url(signature, expected) || !await consumeNonce(configuredEnvironment, nonce)) {
      res.status(401).json({ error: 'Unauthorized origin request' });
      return;
    }
    next();
  } catch {
    res.status(503).json({ error: 'Origin authorization unavailable' });
  }
}
