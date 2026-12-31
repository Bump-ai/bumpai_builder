import { Session, type ChatMessage } from '../models.js';
import BuilderRunRevision from '../models/BuilderRunRevision.mongoose.js';

export function canReplayMessage(message: Pick<ChatMessage, 'role' | 'authorId' | 'stepId' | 'content'>, actorId: string, creatorId: string): boolean {
  return message.role === 'human' && (message.authorId ?? creatorId) === actorId &&
    !/^(?:plan-|protected-build-)/.test(message.stepId ?? '') &&
    !/^Fix \d+ selected security issues?\.$/i.test(message.content);
}

export async function findReplayCheckpoint(projectId: string, sessionId: string, requestId: string, actorId: string, creatorId: string) {
  const [session, firstPrompt, run] = await Promise.all([
    Session.findOne({ _id: sessionId, project: projectId, chatHistory: { $elemMatch: { requestId, role: 'human' } } },
      { 'chatHistory.$': 1 }).lean(),
    Session.findOne({ _id: sessionId, project: projectId },
      { chatHistory: { $elemMatch: { role: 'human' } } }).lean(),
    BuilderRunRevision.findOne({ projectId, sessionId, requestId }).select('beforeCheckpointId').lean(),
  ]);
  const message = session?.chatHistory[0];
  const first = firstPrompt?.chatHistory?.[0];
  if (!message || !first || first.requestId === requestId || !canReplayMessage(message, actorId, creatorId)) return;
  return run?.beforeCheckpointId;
}

/** Keep the full saved conversation while following the active path for model input. */
export function replayConversation(history: ChatMessage[]): ChatMessage[] {
  const prompts = new Map<string, number>();
  history.forEach((message, index) => {
    if (message.role === 'human' && message.requestId && !prompts.has(message.requestId)) prompts.set(message.requestId, index);
  });
  const path: ChatMessage[] = [];
  for (let index = history.length - 1; index >= 0;) {
    const message = history[index];
    path.push(message);
    let boundary = index;
    for (;;) {
      const target = history[boundary];
      if (target.role !== 'human' || !target.replayOfRequestId) break;
      const original = prompts.get(target.replayOfRequestId);
      if (original === undefined || original >= boundary) break;
      boundary = original;
    }
    index = boundary - 1;
  }
  return path.reverse();
}
