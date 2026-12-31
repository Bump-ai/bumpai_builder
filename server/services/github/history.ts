import BuilderRunRevision from '../../models/BuilderRunRevision.mongoose.js';
import { Session, type ChatMessage } from '../../models.js';
import { sendToSession } from '../SocketManager.js';

/** External commits are saved revisions, not fabricated agent tool calls. */
export async function recordGitHubRevision(input: {
  projectId: string; sessionId: string; beforeCheckpointId?: string; afterCheckpointId: string;
  title: string; sha: string; startedAt: Date; sourceRevision?: string;
}) {
  const stamp = new Date();
  const requestId = `github-sync-${input.afterCheckpointId}`;
  const title = input.title.slice(0, 76);
  await BuilderRunRevision.updateOne({ projectId: input.projectId, requestId }, { $setOnInsert: {
    sessionId: input.sessionId, title, beforeCheckpointId: input.beforeCheckpointId,
    afterCheckpointId: input.afterCheckpointId, sourceRevision: input.sourceRevision, startedAt: input.startedAt, finishedAt: stamp,
    outcome: 'completed', creditsUsed: 0,
  } }, { upsert: true });
  const message: ChatMessage = {
    stepId: requestId, requestId, role: 'assistant', timestamp: stamp,
    content: `Imported GitHub commit \`${input.sha.slice(0, 7)}\`. Open Details to review the source changes. Your published app has not been changed.`,
  };
  const result = await Session.updateOne({ _id: input.sessionId, 'chatHistory.stepId': { $ne: requestId } },
    { $push: { chatHistory: message }, $set: { lastUpdated: stamp } });
  if (result.modifiedCount) await sendToSession(input.sessionId, {
    type: 'github_sync_saved', requestId, runCard: { title, savedSource: true },
    messages: [{ id: requestId, requestId, sender: 'ai', kind: 'message', text: message.content, timestamp: stamp.toISOString() }],
  });
  return requestId;
}
