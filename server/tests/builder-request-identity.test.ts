import assert from 'node:assert/strict';
import test from 'node:test';
import { generationRequestId } from '../ai-engine/request-identity.js';

test('one browser UUID identifies the optimistic prompt and the saved generation', () => {
  const browserId = 'req-f955c26f-7762-476f-8f35-308aaf8b79b8';
  assert.equal(generationRequestId(browserId, 'req_1_123', () => false), browserId);
});

test('invalid and reused client IDs cannot replace a server request identity', () => {
  const fallback = 'req_2_456';
  const valid = 'req-f955c26f-7762-476f-8f35-308aaf8b79b8';
  assert.equal(generationRequestId(valid, fallback, () => true), fallback);
  assert.equal(generationRequestId('req_1_123', fallback, () => false), fallback);
  assert.equal(generationRequestId('req-' + 'a'.repeat(100), fallback, () => false), fallback);
  assert.equal(generationRequestId(undefined, fallback, () => false), fallback);
});
