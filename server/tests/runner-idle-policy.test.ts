import assert from 'node:assert/strict';
import test from 'node:test';
import { runnerIdleReason, RUNNER_DISCONNECT_GRACE_MS, RUNNER_PROMPT_IDLE_MS } from '../services/runners/RunnerIdlePolicy.js';
import { RUNNER_CAPACITY_CONFIG } from '../services/runners/RunnerCapacityPolicy.js';

const minute = 60_000;
const start = new Date('2026-10-24T00:00:00Z');
const input = { now: start.getTime(), wakeAt: start, presence: 1, work: 0 };
test('exact 10 minute disconnect and 30 minute prompt deadlines', () => {
  assert.equal(RUNNER_DISCONNECT_GRACE_MS, 10 * minute);
  assert.equal(RUNNER_PROMPT_IDLE_MS, 30 * minute);
  assert.equal(runnerIdleReason({ ...input, presence: 0, idleSince: start, now: +start + 10 * minute - 1 }), null);
  assert.equal(runnerIdleReason({ ...input, presence: 0, idleSince: start, now: +start + 10 * minute }), 'no-editors');
  assert.equal(runnerIdleReason({ ...input, now: +start + 30 * minute - 1 }), null);
  assert.equal(runnerIdleReason({ ...input, now: +start + 30 * minute }), 'prompt-inactive');
});
test('one remaining tab protects against disconnect expiry but not prompt inactivity', () => {
  assert.equal(runnerIdleReason({ ...input, presence: 1, idleSince: start, now: +start + 20 * minute }), null);
  assert.equal(runnerIdleReason({ ...input, presence: 8, now: +start + 31 * minute }), 'prompt-inactive');
});
test('work outliving either deadline completes before cleanup; prompt resets only prompt deadline', () => {
  assert.equal(runnerIdleReason({ ...input, presence: 0, idleSince: start, now: +start + 90 * minute, work: 1 }), null);
  assert.equal(runnerIdleReason({ ...input, now: +start + 40 * minute, lastPromptAt: new Date(+start + 20 * minute) }), null);
  assert.equal(runnerIdleReason({ ...input, presence: 0, idleSince: start, now: +start + 20 * minute, lastPromptAt: new Date(+start + 19 * minute) }), 'no-editors');
});
test('waking an old project gets a fresh bounded interval, not immediate eviction', () => {
  assert.equal(runnerIdleReason({ ...input, lastPromptAt: new Date(+start - 24 * 60 * minute) }), null);
});

test('absence from before the current wake cannot prematurely evict a newly assigned runner', () => {
  assert.equal(runnerIdleReason({ ...input, presence: 0, idleSince: new Date(+start - 60 * minute), now: +start + 9 * minute }), null);
  assert.equal(runnerIdleReason({ ...input, presence: 0, idleSince: new Date(+start - 60 * minute), now: +start + 10 * minute }), 'no-editors');
});
test('DEV remains bounded with room for eight assigned projects and two warm runners', () => {
  assert.equal(RUNNER_CAPACITY_CONFIG.dev.hardLimit, 10);
  assert.equal(RUNNER_CAPACITY_CONFIG.dev.warmTarget, 2);
  assert.equal(RUNNER_CAPACITY_CONFIG.prod.hardLimit, 220, 'production capacity is not silently raised');
});

test('explicit thirty-minute DEV disconnect grace preserves presence, prompt and work precedence', () => {
  const configured = {...input, disconnectMs: 30 * minute, presence: 0, idleSince: start, lastPromptAt: new Date(+start + 10 * minute)};
  assert.equal(runnerIdleReason({...configured, now: +start + 30 * minute - 1}), null);
  assert.equal(runnerIdleReason({...configured, now: +start + 30 * minute}), 'no-editors');
  assert.equal(runnerIdleReason({...configured, presence: 1, now: +start + 30 * minute}), null);
  assert.equal(runnerIdleReason({...configured, presence: 8, now: +start + 40 * minute}), 'prompt-inactive');
  assert.equal(runnerIdleReason({...configured, work: 1, now: +start + 90 * minute}), null);
});

test('a disconnected long build gets the full configured grace after generation finishes', () => {
  const finished = +start + 90 * minute;
  const state = { ...input, lastGenerationActivityAt: new Date(finished), disconnectMs: 15 * minute,
    presence: 0, idleSince: start };
  assert.equal(runnerIdleReason({ ...state, now: finished + 15 * minute - 1 }), null);
  assert.equal(runnerIdleReason({ ...state, now: finished + 15 * minute }), 'no-editors');
  assert.equal(runnerIdleReason({ ...state, presence: 1, now: finished + 30 * minute - 1 }), null);
  assert.equal(runnerIdleReason({ ...state, presence: 1, now: finished + 30 * minute }), 'prompt-inactive');
});
