import { createHash } from 'node:crypto';
import Redis from 'ioredis';
import type { RunnerEnvironment } from './RunnerTypes.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';
import { PRESENCE_LEASE_LUA } from './RunnerPresenceScripts.js';

// Hidden browser tabs may throttle JS to one minute. Missing clients still
// expire without relying on unload or a half-open WS/SSE connection.
const PRESENCE_TTL_MS = 120_000;
const WORK_TTL_MS = 45_000;
const HEAVY_WORK_TTL_MS = 60_000;
let sharedRedis: Redis | null = null;

function redisClient(): Redis {
  if (sharedRedis) return sharedRedis;
  const uri = process.env.REDIS_URI;
  if (!uri) throw new Error('REDIS_URI is required while Runner V2 is enabled');
  sharedRedis = new Redis(uri, {
    enableOfflineQueue: true,
    maxRetriesPerRequest: 3,
    lazyConnect: false
  });
  sharedRedis.on('error', () => console.error('[RunnerPresence] Redis coordination error'));
  return sharedRedis;
}

function environment(): RunnerEnvironment {
  const value = (process.env.BUMPAI_ENVIRONMENT || '').toLowerCase();
  if (value !== 'dev' && value !== 'prod') throw new Error('BUMPAI_ENVIRONMENT must be dev or prod');
  return value;
}

function safeId(value: string): string {
  if (!/^[a-f\d]{24}$/i.test(value)) throw new Error('Runner presence project ID is invalid');
  return value.toLowerCase();
}

function key(kind: 'presence' | 'work', env: RunnerEnvironment, aiProjectId: string): string {
  return `runner:v2:${env}:${kind}:${safeId(aiProjectId)}`;
}

function memberId(parts: string[]): string {
  return createHash('sha256').update(parts.join(':')).digest('hex');
}

export function getRunnerHeavyWorkLimit(): number {
  const raw = process.env.RUNNER_HEAVY_WORK_LIMIT || '';
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('RUNNER_HEAVY_WORK_LIMIT must be an integer between 1 and 100');
  }
  return limit;
}

async function refresh(kind: 'presence' | 'work', aiProjectId: string, member: string, ttlMs: number, generation = false): Promise<void> {
  const redis = redisClient();
  const coordinationKey = key(kind, environment(), aiProjectId);
  const results = kind === 'presence' ? null : await redis
    .multi()
    .zadd(coordinationKey, Date.now() + ttlMs, member)
    .pexpire(coordinationKey, ttlMs * 4)
    .exec();
  if (kind === 'presence') {
    await redis.eval(PRESENCE_LEASE_LUA, 2, coordinationKey, `${coordinationKey}:state`, 'refresh', Date.now(), ttlMs, member);
  } else if (!results || results.some(([error]) => error)) throw new Error('Runner activity could not be renewed');
  // Shares a durable compare-and-swap fence with the controller's drain
  // transaction. A new work lease cannot start after the drain wins.
  const touched = await ProjectMetadata.updateOne(
    { aiProjectId: safeId(aiProjectId), runnerStatus: { $ne: 'draining' } },
    { $inc: { runnerActivityVersion: 1 }, ...(generation ? { $currentDate: { runnerLastGenerationActivityAt: true } } : {}) }
  );
  if (kind === 'work' && touched.matchedCount !== 1) {
    await release(kind, aiProjectId, member);
    throw new Error('Runner is draining; retry after it is ready');
  }
}

async function release(kind: 'presence' | 'work', aiProjectId: string, member: string): Promise<void> {
  const coordinationKey = key(kind, environment(), aiProjectId);
  if (kind === 'presence') {
    await redisClient().eval(PRESENCE_LEASE_LUA, 2, coordinationKey, `${coordinationKey}:state`, 'release', Date.now(), PRESENCE_TTL_MS, member);
  } else await redisClient().zrem(coordinationKey, member);
}

export interface RenewableRunnerLease {
  refresh(): Promise<void>;
  release(): Promise<void>;
}

export function createRunnerPresenceLease(
  aiProjectId: string,
  sessionId: string,
  userId: string,
  connectionId: string
): RenewableRunnerLease {
  const member = memberId(['presence', aiProjectId, sessionId, userId, connectionId]);
  return {
    refresh: () => refresh('presence', aiProjectId, member, PRESENCE_TTL_MS),
    release: () => release('presence', aiProjectId, member)
  };
}

export function createRunnerWorkLease(aiProjectId: string, requestId: string, purpose: 'generation' | 'maintenance' = 'maintenance'): RenewableRunnerLease {
  const member = memberId(['work', aiProjectId, requestId]);
  return {
    refresh: () => refresh('work', aiProjectId, member, WORK_TTL_MS, purpose === 'generation'),
    release: async () => {
      // Start the full idle window before exposing zero work to the controller.
      // Periodic background draft saves must never extend that window.
      if (purpose === 'generation') await ProjectMetadata.updateOne(
        { aiProjectId: safeId(aiProjectId), runnerStatus: { $ne: 'draining' } },
        { $currentDate: { runnerLastGenerationActivityAt: true }, $inc: { runnerActivityVersion: 1 } },
      );
      await release('work', aiProjectId, member);
    }
  };
}

export async function withRunnerWorkLease<T>(aiProjectId: string, requestId: string, task: () => Promise<T>): Promise<T> {
  const lease = createRunnerWorkLease(aiProjectId, requestId);
  await lease.refresh();
  const timer = setInterval(() => {
    lease.refresh().catch(() => console.error('[RunnerPresence] Background work lease refresh failed'));
  }, 15_000);
  try {
    return await task();
  } finally {
    clearInterval(timer);
    await lease.release().catch(() => console.error('[RunnerPresence] Background work lease release failed'));
  }
}

const ACQUIRE_HEAVY_WORK_LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
redis.call('ZADD', KEYS[1], ARGV[2], ARGV[4])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[5]))
return 1
`;

const REFRESH_HEAVY_WORK_LUA = `
if redis.call('ZSCORE', KEYS[1], ARGV[2]) == false then return 0 end
redis.call('ZADD', KEYS[1], 'XX', ARGV[1], ARGV[2])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[3]))
return 1
`;

function heavyWorkKey(env: RunnerEnvironment): string {
  return `runner:v2:${env}:semaphore:heavy`;
}

function abortError(): Error {
  const error = new Error('AbortError');
  error.name = 'AbortError';
  return error;
}

async function waitForSemaphoreRetry(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw abortError();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, 200 + Math.floor(Math.random() * 200));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Distributed cap for CPU/memory-heavy build, install, and browser operations. */
export async function acquireRunnerHeavyWorkLease(
  aiProjectId: string,
  requestId: string,
  signal?: AbortSignal
): Promise<RenewableRunnerLease> {
  const env = environment();
  const redis = redisClient();
  const semaphoreKey = heavyWorkKey(env);
  const member = memberId(['heavy', safeId(aiProjectId), requestId]);
  const limit = getRunnerHeavyWorkLimit();

  while (true) {
    if (signal?.aborted) throw abortError();
    const now = Date.now();
    const acquired = Number(await redis.eval(
      ACQUIRE_HEAVY_WORK_LUA,
      1,
      semaphoreKey,
      now,
      now + HEAVY_WORK_TTL_MS,
      limit,
      member,
      HEAVY_WORK_TTL_MS * 4
    ));
    if (acquired === 1) break;
    await waitForSemaphoreRetry(signal);
  }

  return {
    refresh: async () => {
      const refreshed = Number(await redis.eval(
        REFRESH_HEAVY_WORK_LUA,
        1,
        semaphoreKey,
        Date.now() + HEAVY_WORK_TTL_MS,
        member,
        HEAVY_WORK_TTL_MS * 4
      ));
      if (refreshed !== 1) throw new Error('Runner heavy-work semaphore lease expired');
    },
    release: async () => { await redis.zrem(semaphoreKey, member); }
  };
}

export async function withRunnerHeavyWorkLease<T>(
  aiProjectId: string,
  operationId: string,
  task: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const lease = await acquireRunnerHeavyWorkLease(aiProjectId, operationId, signal);
  const timer = setInterval(() => {
    lease.refresh().catch(() => console.error('[RunnerPresence] Heavy-work semaphore refresh failed'));
  }, 20_000);
  try {
    return await task();
  } finally {
    clearInterval(timer);
    await lease.release().catch(() => console.error('[RunnerPresence] Heavy-work semaphore release failed'));
  }
}

async function countLive(kind: 'presence' | 'work', env: RunnerEnvironment, aiProjectId: string, now: number): Promise<number> {
  const redis = redisClient();
  const coordinationKey = key(kind, env, aiProjectId);
  await redis.zremrangebyscore(coordinationKey, '-inf', now);
  return redis.zcard(coordinationKey);
}

export async function getRunnerActivity(env: RunnerEnvironment, aiProjectId: string, now = Date.now()): Promise<{ presence: number; work: number; noEditorsSince?: Date }> {
  const coordinationKey = key('presence', env, aiProjectId);
  const [presenceState, work] = await Promise.all([
    redisClient().eval(PRESENCE_LEASE_LUA, 2, coordinationKey, `${coordinationKey}:state`, 'read', now, PRESENCE_TTL_MS, ''),
    countLive('work', env, aiProjectId, now)
  ]);
  const [presence, emptySince] = presenceState as [number, number];
  return { presence, work, ...(presence === 0 && emptySince > 0 ? { noEditorsSince: new Date(emptySince) } : {}) };
}

export async function hasRunnerActivity(env: RunnerEnvironment, aiProjectId: string, now = Date.now()): Promise<boolean> {
  const activity = await getRunnerActivity(env, aiProjectId, now);
  return activity.presence + activity.work > 0;
}

export async function recordRunnerPrompt(projectId: string): Promise<boolean> {
  const result = await ProjectMetadata.updateOne(
    { _id: projectId, runnerStatus: { $ne: 'draining' }, status: { $ne: 'deleted' } },
    { $set: { runnerLastPromptAt: new Date() }, $inc: { runnerActivityVersion: 1 } }
  );
  return result.matchedCount === 1;
}

export async function publishSessionEvent(sessionId: string, payload: Record<string, unknown>): Promise<void> {
  if (!sessionId) return;
  await redisClient().publish(`session:${sessionId}`, JSON.stringify(payload));
}

export async function publishRunnerStatus(sessionId: string, payload: Record<string, unknown>): Promise<void> {
  await publishSessionEvent(sessionId, { type: 'runner_status_update', ...payload });
}

export async function publishRunnerWake(env: RunnerEnvironment): Promise<void> {
  await redisClient().publish(`runner:v2:${env}:wake`, JSON.stringify({ type: 'runner_request_available' }));
}
