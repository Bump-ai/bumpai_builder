import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeBuilderRunnerStatus } from '../src/lib/builder/runner-status.js';

test('RunnerRequest READY reconnect is treated as an active Builder runner', () => {
  assert.equal(normalizeBuilderRunnerStatus('READY'), 'active');
  assert.equal(normalizeBuilderRunnerStatus('ready'), 'active');
});

test('runner lifecycle states remain stable and unknown values fail closed', () => {
  assert.equal(normalizeBuilderRunnerStatus('restoring'), 'restoring');
  assert.equal(normalizeBuilderRunnerStatus('idle'), 'idle');
  assert.equal(normalizeBuilderRunnerStatus('unexpected'), 'failed');
  assert.equal(normalizeBuilderRunnerStatus(null), 'failed');
});
