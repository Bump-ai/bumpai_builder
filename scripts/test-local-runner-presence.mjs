import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { localEnvironment } from './local-env.mjs';
import { PRESENCE_LEASE_LUA } from '../server/services/runners/RunnerPresenceScripts.ts';
import { runnerIdleReason } from '../server/services/runners/RunnerIdlePolicy.ts';

const redis = new Redis(localEnvironment().REDIS_URI, { maxRetriesPerRequest: 1 });
const key = `bump-local-presence-test:${randomUUID()}`;
const keys = [key, `${key}:state`];
const ttl = 120000;
const start = Date.now();
const action = (op, elapsed, member = '') => redis.eval(PRESENCE_LEASE_LUA, 2, ...keys, op, start + elapsed, ttl, member);
try {
  assert.deepEqual(await action('refresh', 0, 'chrome-on-pod-one'), [1, 0]);
  assert.deepEqual(await action('refresh', 1000, 'edge-on-pod-two'), [2, 0]);
  assert.deepEqual(await action('release', 2000, 'chrome-on-pod-one'), [1, 0]);
  assert.deepEqual(await action('release', 3000, 'edge-on-pod-two'), [0, start + 3000]);
  assert.deepEqual(await action('read', 60000), [0, start + 3000], 'controller reads do not restart the clock');
  assert.deepEqual(await action('refresh', 61000, 'reconnected'), [1, 0]);
  assert.deepEqual(await action('release', 62000, 'reconnected'), [0, start + 62000], 'reconnect between polls resets absence');
  assert.deepEqual(await action('refresh', 63000, 'crashed-tab'), [1, 0]);
  assert.deepEqual(await action('read', 63000 + ttl + 5000), [0, start + 63000 + ttl], 'crashes use the actual final lease expiry');
  const expired = { now: start + 2000000, wakeAt: new Date(start), idleSince: new Date(start + 62000), presence: 0, work: 1 };
  assert.equal(runnerIdleReason(expired), null, 'running generation blocks cleanup');
  assert.equal(runnerIdleReason({ ...expired, work: 0 }), 'prompt-inactive');
  console.log('PASS: real Redis multi-tab presence, last-close timing, reconnect, lease expiry and work protection');
} finally {
  await redis.del(...keys);
  redis.disconnect();
}
