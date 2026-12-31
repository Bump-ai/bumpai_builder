import assert from 'node:assert/strict';
import test from 'node:test';
import { RunHistoryCache } from '../../src/lib/builder/run-history-cache.js';

test('history text requests coalesce and reopening uses the resolved cache', async () => {
  const cache = new RunHistoryCache<{ text: string }>();
  let loads = 0;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const load = async () => { loads++; await pending; return { text: 'diff text' }; };
  const first = cache.get('run', load);
  const second = cache.get('run', load);
  assert.equal(loads, 1);
  release();
  assert.deepEqual(await first, await second);
  assert.deepEqual(cache.peek('run'), { text: 'diff text' });
  await cache.get('run', async () => { throw new Error('must not refetch'); });
});

test('history cache bounds entries and drops data on account changes', async () => {
  const cache = new RunHistoryCache<string>(100, 2);
  cache.setScope('owner');
  await cache.get('a', async () => 'a');
  await cache.get('b', async () => 'b');
  await cache.get('c', async () => 'c');
  assert.equal(cache.peek('a'), undefined);
  assert.equal(cache.peek('b'), 'b');
  cache.setScope('editor');
  assert.equal(cache.peek('b'), undefined);
});

test('account changes reject stale in-flight results and failed loads are retryable', async () => {
  const cache = new RunHistoryCache<string>();
  let release!: (value: string) => void;
  cache.setScope('owner');
  const loading = cache.get('run', () => new Promise<string>(resolve => { release = resolve; }));
  cache.setScope('editor');
  release('private owner text');
  await assert.rejects(loading, /account changed/);
  assert.equal(cache.peek('run'), undefined);
  await assert.rejects(cache.get('run', async () => { throw new Error('offline'); }), /offline/);
  assert.equal(await cache.get('run', async () => 'editor text'), 'editor text');
});
