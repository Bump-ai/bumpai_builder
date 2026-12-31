import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage } from '../models.js';
import { canReplayMessage, replayConversation } from '../services/messageReplay.js';

const turn = (id: string, replayOfRequestId?: string): ChatMessage[] => [
  { role: 'human', content: `${id} prompt`, requestId: id, replayOfRequestId, timestamp: new Date() },
  { role: 'assistant', content: `${id} answer`, requestId: id, timestamp: new Date() },
];

test('replay cuts model context at the edited prompt and preserves the full transcript', () => {
  const transcript = [...turn('first'), ...turn('second'), ...turn('later'), ...turn('revision', 'second'), ...turn('followup')];
  assert.deepEqual(replayConversation(transcript).map(entry => entry.requestId), ['first', 'first', 'revision', 'revision', 'followup', 'followup']);
  assert.equal(transcript.length, 10);
  assert.deepEqual(replayConversation([...transcript, ...turn('alternate', 'later')]).map(entry => entry.requestId),
    ['first', 'first', 'second', 'second', 'alternate', 'alternate']);
  assert.deepEqual(replayConversation([...transcript, ...turn('revision-of-revision', 'revision')]).map(entry => entry.requestId),
    ['first', 'first', 'revision-of-revision', 'revision-of-revision']);
});

test('replay enforces authorship and excludes privileged and internal prompts', () => {
  const [prompt] = turn('original');
  assert.equal(canReplayMessage({ ...prompt, authorId: 'editor' }, 'editor', 'creator'), true);
  assert.equal(canReplayMessage({ ...prompt, authorId: 'editor' }, 'creator', 'creator'), false);
  assert.equal(canReplayMessage(prompt, 'editor', 'creator'), false);
  assert.equal(canReplayMessage(prompt, 'creator', 'creator'), true);
  assert.equal(canReplayMessage({ ...prompt, stepId: 'protected-build-original' }, 'creator', 'creator'), false);
  assert.equal(canReplayMessage({ ...prompt, content: 'Fix 1 selected security issue.' }, 'creator', 'creator'), false);
});
