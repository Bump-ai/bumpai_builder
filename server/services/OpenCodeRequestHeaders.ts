import { createHash, randomUUID } from 'node:crypto';

/** Keep routing stable across model changes, retries and credential rotation. */
export function openCodeRequestHeaders(conversationId?: string, userId = ''): Record<string, string> {
  const conversation = conversationId?.trim() || randomUUID();
  const session = createHash('sha256').update(JSON.stringify([userId, conversation])).digest('hex');
  return {
    'x-opencode-session': `bumpai-${session}`,
    'user-agent': 'bumpai-coding-agent/1.0',
  };
}
