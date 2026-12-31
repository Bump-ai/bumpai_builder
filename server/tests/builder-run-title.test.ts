import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage } from '../models.js';
import { builderRunTitle } from '../services/builderRunTitle.js';

const entry = (data: Partial<ChatMessage>): ChatMessage => ({
  role: 'status', timestamp: new Date(), requestId: 'run', content: '', ...data,
});

test('a review with no file edits keeps the title from its own final reply', () => {
  const history = [
    entry({ stepId: 'security-tool-run-inspect' }),
    entry({ role: 'assistant', content: '**Reviewed recipe access rules**\n\nI checked the selected policy.' }),
    entry({ role: 'assistant', requestId: 'later', content: '**Unrelated answer**' }),
  ];
  assert.equal(builderRunTitle(history, 'run', 'completed', false, false), 'Reviewed recipe access rules');
  assert.equal(builderRunTitle(history, 'run', 'failed', false, false), 'Security review needs attention');
});

test('missing or invalid titles get a safe fallback while questions stay as chat replies', () => {
  const invalidTitle = entry({ role: 'assistant', content: '**See https://example.test/private**' });
  const question = entry({ role: 'assistant', content: 'Who should be the admin?', stepId: 'build-clarification-question' });
  assert.equal(builderRunTitle([invalidTitle], 'run', 'completed', true, false), 'Updated the app');
  assert.equal(builderRunTitle([question], 'run', 'completed', false, false), undefined);
  assert.equal(builderRunTitle([entry({ isToolCall: true, stepId: 'run-progress-timer' }), invalidTitle], 'run', 'completed', false, false), undefined);
  assert.equal(builderRunTitle([], 'run', 'cancelled', false, true), 'Security review stopped');
});
