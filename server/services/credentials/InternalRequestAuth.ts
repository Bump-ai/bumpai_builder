import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import Redis from 'ioredis';

declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
    }
  }
}

const MAX_SKEW_MS = 30_000;
let replayClient: Redis | null = null;
const localNonces = new Map<string, number>();

/** Release the broker's replay-protection connection when its HTTP server stops. */
export async function closeInternalRequestAuth(): Promise<void> {
  const client = replayClient;
  replayClient = null;
  localNonces.clear();
  if (!client) return;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    if (client.status !== 'wait' && client.status !== 'end') {
      await Promise.race([
        client.quit(),
        new Promise<void>((resolve) => { timeout = setTimeout(resolve, 2000); }),
      ]);
    }
  } finally {
    clearTimeout(timeout);
    client.disconnect();
  }
}

function requiredSecret(): string {
  const value = process.env.CREDENTIAL_BROKER_INTERNAL_SECRET?.trim();
  if (!value || value.length < 32) throw new Error('CREDENTIAL_BROKER_INTERNAL_SECRET must contain at least 32 characters');
  return value;
}

function digestBody(body: Buffer): string {
  return createHash('sha256').update(body).digest('hex');
}

function canonical(input: { timestamp: string; nonce: string; method: string; path: string; body: Buffer }): string {
  return [input.timestamp, input.nonce, input.method.toUpperCase(), input.path, digestBody(input.body)].join('\n');
}

export function signInternalRequest(input: { method: string; path: string; body: Buffer }) {
  const timestamp = String(Date.now());
  const nonce = randomUUID();
  const signature = createHmac('sha256', requiredSecret()).update(canonical({ ...input, timestamp, nonce })).digest('hex');
  return {
    'x-bumpai-service-timestamp': timestamp,
    'x-bumpai-service-nonce': nonce,
    'x-bumpai-service-signature': signature,
  };
}

async function consumeNonce(nonce: string): Promise<boolean> {
  const redisUri = process.env.REDIS_URI?.trim();
  if (redisUri) {
    replayClient ||= new Redis(redisUri, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    if (replayClient.status === 'wait') await replayClient.connect();
    return (await replayClient.set(`credential-broker:nonce:${nonce}`, '1', 'PX', MAX_SKEW_MS * 2, 'NX')) === 'OK';
  }
  if (process.env.NODE_ENV !== 'test') throw new Error('REDIS_URI is required for credential-broker replay protection');
  const now = Date.now();
  for (const [key, expiresAt] of localNonces) if (expiresAt <= now) localNonces.delete(key);
  if (localNonces.has(nonce)) return false;
  localNonces.set(nonce, now + MAX_SKEW_MS * 2);
  return true;
}

export async function requireInternalRequest(req: Request, res: Response, next: NextFunction) {
  try {
    const timestamp = req.header('x-bumpai-service-timestamp') || '';
    const nonce = req.header('x-bumpai-service-nonce') || '';
    const signature = req.header('x-bumpai-service-signature') || '';
    const timestampMs = Number(timestamp);
    if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > MAX_SKEW_MS) {
      return res.status(401).json({ error: 'Internal request expired', code: 'INTERNAL_AUTH_EXPIRED' });
    }
    if (!/^[0-9a-f-]{36}$/i.test(nonce) || !/^[0-9a-f]{64}$/i.test(signature)) {
      return res.status(401).json({ error: 'Invalid internal authentication', code: 'INTERNAL_AUTH_INVALID' });
    }
    const expected = createHmac('sha256', requiredSecret()).update(canonical({
      timestamp,
      nonce,
      method: req.method,
      path: req.originalUrl.split('?')[0],
      body: req.rawBody || Buffer.alloc(0),
    })).digest();
    const actual = Buffer.from(signature, 'hex');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      return res.status(401).json({ error: 'Invalid internal authentication', code: 'INTERNAL_AUTH_INVALID' });
    }
    if (!(await consumeNonce(nonce))) {
      return res.status(409).json({ error: 'Internal request replayed', code: 'INTERNAL_AUTH_REPLAY' });
    }
    next();
  } catch (error) {
    console.error('[CredentialBroker] Internal authentication unavailable:', error instanceof Error ? error.message : error);
    res.status(503).json({ error: 'Internal authentication unavailable', code: 'INTERNAL_AUTH_UNAVAILABLE' });
  }
}
