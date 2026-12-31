import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRunFeedback } from '../../src/lib/builder/run-feedback.js';
import { cleanTimeline } from '../../src/lib/builder/run-timeline.js';

test('feedback validates reasons and comment length without accepting actor overrides', () => {
  assert.deepEqual(parseRunFeedback({ feedback: 'dislike', reasons: ['design', 'design'], comment: ' Needs clearer labels. ' }),
    { feedback: 'dislike', reasons: ['design'], comment: 'Needs clearer labels.' });
  assert.deepEqual(parseRunFeedback({ feedback: 'like' }), { feedback: 'like', reasons: [], comment: '' });
  assert.deepEqual(parseRunFeedback({ feedback: null }), { feedback: null, reasons: [], comment: '' });
  for (const input of [null, [], { feedback: 'bad' }, { feedback: 'like', actorId: 'other' },
    { feedback: 'dislike', reasons: ['invalid'] }, { feedback: 'dislike', reasons: 'design' },
    { feedback: 'dislike', comment: 'x'.repeat(2001) }, { feedback: null, comment: 'x' },
    { feedback: 'like', reasons: ['design'] }]) assert.throws(() => parseRunFeedback(input));
});

test('database setup details collapse while actual modifications, queries and failures remain', () => {
  const input = [
    ['Set up the database', 'completed'], ['Inspected database schema', 'completed'],
    ['Checked database capabilities', 'completed'], ['Planned database access', 'completed'],
    ['Planned database access', 'completed'], ['Modified database', 'completed'],
    ['Queried database', 'completed'], ['Planned database access', 'failed'],
  ].map(([label, status]) => ({ label, status, timestamp: '2026-11-05T00:00:00Z' }));
  assert.deepEqual(cleanTimeline(input).map(row => row.label),
    ['Set up the database', 'Modified database', 'Queried database', 'Planned database access']);
});
