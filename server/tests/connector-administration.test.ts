import test from 'node:test';
import assert from 'node:assert/strict';
import { effectivePolicy, mayCreate, creationPolicies } from '../../src/lib/builder/connector-administration.js';

test('creation defaults follow the active workspace plan and restore saved policy on upgrade', () => {
  assert.equal(effectivePolicy(false), 'editors');
  assert.equal(effectivePolicy(true), 'admins');
  assert.equal(effectivePolicy(false, 'none'), 'editors');
  assert.equal(effectivePolicy(true, 'none'), 'none');
});

test('only the allowed workspace roles may create credentials', () => {
  for (const role of ['owner', 'admin', 'editor', 'viewer', undefined]) {
    assert.deepEqual(creationPolicies.map(policy => mayCreate(role, policy)),
      [false, role === 'owner' || role === 'admin', ['owner','admin','editor'].includes(role ?? '')]);
  }
});
