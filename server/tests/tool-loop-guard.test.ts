import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_CONSECUTIVE_BUILD_ONLY_ACTIONS,
  nextConsecutiveBuildOnlyActionCount,
  shouldStopRepeatedBuildOnlyTurn,
} from '../services/toolLoopGuard.js';

test('stops a provider before a fourth consecutive build-only action', () => {
  let completed = 0;
  const buildTurn = [{ name: 'build_project' }];

  for (let index = 0; index < MAX_CONSECUTIVE_BUILD_ONLY_ACTIONS; index += 1) {
    assert.equal(shouldStopRepeatedBuildOnlyTurn(completed, buildTurn), false);
    completed = nextConsecutiveBuildOnlyActionCount(completed, buildTurn);
  }

  assert.equal(shouldStopRepeatedBuildOnlyTurn(completed, buildTurn), true);
});

test('a non-build action resets the consecutive build-only counter', () => {
  const buildTurn = [{ name: 'build_project' }];
  let completed = nextConsecutiveBuildOnlyActionCount(0, buildTurn);
  completed = nextConsecutiveBuildOnlyActionCount(completed, [{ name: 'write_file' }]);

  assert.equal(completed, 0);
  assert.equal(shouldStopRepeatedBuildOnlyTurn(completed, buildTurn), false);
});
