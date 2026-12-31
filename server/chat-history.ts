// File: server/chat-history.ts
import { Session } from './models.js';
import { ChatMessage } from './models.js';
import * as path from 'path';
import { visiblePlanReply } from '../src/lib/builder/planning-copy.js';
import { isSecurityScanNotice } from '../src/lib/builder/wire-normalizer.js';

import { historyWithSecurityNotices } from './services/app-security/chat-preservation.js';
import { replayConversation } from './services/messageReplay.js';
import { readTimelineDetail } from '../src/lib/builder/run-timeline.js';

function isRunActivity(message: ChatMessage) {
  return message.role === 'status' && message.isToolCall && /^run-(?:tool|progress)-/.test(message.stepId ?? '');
}

export function formatRunActivity(message: ChatMessage) {
  const detail = readTimelineDetail(message.timelineDetail);
  const progress = message.stepId?.startsWith('run-progress-') === true;
  const label = progress && detail?.kind === 'note' ? detail.text.slice(0, 160) : message.content;
  return {
    type: 'run_activity', role: 'run_activity', parts: [{ text: label }], label,
    requestId: message.requestId, stepId: message.stepId, timestamp: message.timestamp,
    status: message.status, progress, timelineLabel: message.content, detail,
  };
}

export async function loadRunActivities(sessionId: string, requestId: string) {
  const session = await Session.findById(sessionId).select('chatHistory').lean();
  const history: ChatMessage[] = session?.chatHistory ?? [];
  return history.filter(message => message.requestId === requestId && isRunActivity(message)).map(formatRunActivity);
}

export class ChatHistoryManager {
  private history: ChatMessage[] = [];
  private sessionId: string;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
  }

  addMessage(role: 'human' | 'assistant' | 'system' | 'status' | 'build' | 'subtask', content: string, options?: {
    stepId?: string;
    requestId?: string;
    authorId?: string;
    connectorIds?: ChatMessage["connectorIds"];
    replayOfRequestId?: string;
    status?: 'in-progress' | 'completed' | 'failed';
    isToolCall?: boolean;
    timelineDetail?: ChatMessage['timelineDetail'];
    files?: Array<{
      name: string;
      url: string;
      mimeType: string;
      filename?: string;
      path?: string;
    }>;
  }): void {
    const hasFiles = options?.files && options.files.length > 0;

    // ✅ FIXED: Prevent empty messages unless they have files
    if ((!content || content.trim() === '') && !hasFiles) {
      console.warn(`[History] Skipping empty message for role: ${role}`);
      return;
    }

    const message: ChatMessage = {
      role,
      content: content ? content.trim() : '',
      timestamp: new Date(),
      stepId: options?.stepId,
      requestId: options?.requestId,
      authorId: options?.authorId,
      connectorIds: options?.connectorIds,
      replayOfRequestId: options?.replayOfRequestId,
      status: options?.status,
      isToolCall: options?.isToolCall || false,
      timelineDetail: options?.timelineDetail,
      files: options?.files
    };
    
    this.history.push(message);
    console.log(`[History] Added ${role} message: ${message.content.substring(0, 50)}${message.content.length > 50 ? '...' : ''}`);
  }

  getHistory(): ChatMessage[] {
    return [...this.history];
  }

  getRecentHistory(limit: number = 10): ChatMessage[] {
    return this.history.slice(-limit);
  }

  addEdit(requestId: string, path: string, action: string) {
    let editMsg = this.history.find(m => m.stepId === `edits-${requestId}`);
    if (!editMsg) {
        editMsg = {
            role: 'status',
            content: 'edits_placeholder',
            timestamp: new Date(),
            stepId: `edits-${requestId}`,
            isToolCall: false,
            edits: []
        } as any;
        this.history.push(editMsg!);
    }
    
    editMsg!.edits = editMsg!.edits || [];
    
    // Remove the file if it's already in the list to prevent duplicates
    editMsg!.edits = editMsg!.edits.filter((e: any) => e.path !== path);
    
    // Add to the front so recent edits are at the top
    editMsg!.edits.unshift({ path, action, timestamp: new Date() });
  }

  // ✅ FIXED: Proper format for React frontend with filtering
  toReactFormat(activeRequestId?: string): Array<any> {
    return this.history
      .filter(msg => {
        if (isSecurityScanNotice(msg.stepId) || isSecurityScanNotice(msg.requestId)) return false;
        // Filter out system messages and unwanted tool calls
        if (msg.role === 'system') return false;
        if (msg.role === 'subtask') return false;
        if (msg.isToolCall && msg.role === 'status') {
          return Boolean(activeRequestId && msg.requestId === activeRequestId && isRunActivity(msg));
        }
        if (!msg.content && (!msg.edits || msg.edits.length === 0)) return false;
        return true;
      })
      .map(msg => {
        if (isRunActivity(msg)) return formatRunActivity(msg);
        if (msg.role === 'status' && msg.stepId?.startsWith('connector-request-')) {
          return { role: 'connector-request', parts: [{ text: msg.content }], stepId: msg.stepId, requestId: msg.requestId, timestamp: msg.timestamp };
        }
        if (msg.role === 'status' && msg.stepId?.startsWith('project-secret-request-')) {
          return { role: 'project-secret-request', parts: [{ text: msg.content }], stepId: msg.stepId, requestId: msg.requestId, timestamp: msg.timestamp };
        }
        if (msg.stepId?.startsWith('security-tool-')) {
          return { role: 'security', parts: [{ text: msg.content }], stepId: msg.stepId, requestId: msg.requestId, status: 'completed', timestamp: msg.timestamp };
        }
        if (msg.role === 'build') {
          return {
            role: 'build',
            parts: [{ text: msg.content }],
            stepId: msg.stepId,
            requestId: msg.requestId,
            status: msg.status,
            timestamp: msg.timestamp,
          };
        }
        if (msg.stepId?.startsWith('edits-')) {
          return {
            role: 'status',
            type: 'edits',
            requestId: msg.stepId.replace('edits-', ''),
            edits: msg.edits,
            stepId: msg.stepId,
            timestamp: msg.timestamp
          };
        }
        
        // Regular user/assistant messages
        const requestId = msg.requestId || (msg.stepId?.startsWith('plan-request-')
          ? msg.stepId.slice('plan-request-'.length)
          : msg.stepId?.startsWith('plan-ack-')
            ? msg.stepId.slice('plan-ack-'.length)
            : undefined);
        return {
          role: msg.role === 'human' ? 'user' : 'model',
          parts: [{ text: msg.stepId?.startsWith('plan-ack-') ? visiblePlanReply(msg.content) : msg.content }],
          timestamp: msg.timestamp,
          files: msg.files, // Include files for UI rendering
          requestId,
          stepId: msg.stepId,
          authorId: msg.authorId,
          connectorIds: msg.connectorIds,
          replayOfRequestId: msg.replayOfRequestId,
        };
      });
  }

  // ✅ Convert to Gemini format (for AI communication)
  toGeminiFormat(): Array<{ role: string; content: string }> {
    return replayConversation(this.history)
      .filter(msg => 
        !isSecurityScanNotice(msg.stepId) && !isSecurityScanNotice(msg.requestId) &&
        (msg.role === 'human' || msg.role === 'assistant') && 
        !msg.isToolCall &&
        ((msg.content && msg.content.trim() !== '') || (msg.files && msg.files.length > 0))
      )
      .map(msg => {
        let text = msg.content || '';

        // ✅ DYNAMICALLY RECONSTRUCT SYSTEM NOTES FOR HISTORY
        // This ensures the AI remembers where files are located even after multiple turns,
        // without cluttering the database with raw system instructions.
        if (msg.role === 'human' && msg.files && msg.files.length > 0) {
            const filesInfo = msg.files
                .map(f => {
                    // Reconstruct the agent's absolute path from the stored URL/filename
                    // Since we know files are stored in /app/.bumpai/attachments/ on the runner
                    const filename = (f as any).filename || path.basename(f.url);
                    const storedPath = (f as any).path;
                    const agentPath = storedPath || `/app/.bumpai/attachments/${filename}`;
                    return `- "${f.name}" (Unique ID: ${filename}) is stored at absolute path: ${agentPath}`;
                })
                .join('\n');
            
            const systemNote = `\n\n[SYSTEM NOTE: The user attached these files in this message. They are available at these absolute paths if you need to copy them to /app/public/ or /app/src/assets/:]\n${filesInfo}`;
            console.log(`[History] 🛠️ Reconstructed System Note for message: "${text.substring(0, 30)}..." -> ${systemNote}`);
            text += systemNote;
        }

        return {
          role: msg.role,
          content: text.trim()
        };
      });
  }

  // ✅ FIXED: Robust database saving with upsert
  async saveToDatabase(): Promise<void> {
    try {
      // Use upsert to create session if it doesn't exist
      const result = await Session.findByIdAndUpdate(
        this.sessionId, 
        [{ $set:{chatHistory:historyWithSecurityNotices(this.history),lastUpdated:new Date()} }],
        { 
          updatePipeline: true,
          upsert: true, 
          new: true,
          setDefaultsOnInsert: true
        }
      );
      
      console.log(`[History] ✅ Saved ${this.history.length} messages to DB for session: ${this.sessionId}`);
    } catch (error) {
      console.error(`[History] ❌ Error saving to database for session ${this.sessionId}:`, error);
      throw error; // Re-throw to handle upstream
    }
  }

  // ✅ FIXED: Robust database loading with error handling
  async loadFromDatabase(): Promise<void> {
    try {
      const session = await Session.findById(this.sessionId).lean();
      
      if (!session || !session.chatHistory || session.chatHistory.length === 0) {
        console.log(`[History] No existing session found for ID: ${this.sessionId}, starting fresh`);
        this.history = [];
        return;
      }
      
      // Hydrate messages with proper type conversion
      this.history = session.chatHistory
        .filter((msg: any) => (msg && msg.content) || (msg && msg.edits && msg.edits.length > 0)) // Filter out invalid messages but keep edits
        .map((msg: any) => ({
          role: msg.role,
          content: msg.content?.trim() || '',
          timestamp: new Date(msg.timestamp),
          stepId: msg.stepId,
          requestId: msg.requestId,
          authorId: msg.authorId,
          connectorIds: msg.connectorIds,
          replayOfRequestId: msg.replayOfRequestId,
          timelineDetail: msg.timelineDetail,
          status: msg.status,
          isToolCall: msg.isToolCall || false,
          edits: msg.edits || [],
          files: msg.files || [] // Load files from DB
        }));
      
      console.log(`[History] ✅ Loaded ${this.history.length} messages from DB for session: ${this.sessionId}`);
      
    } catch (error) {
      console.error(`[History] ❌ Error loading from database for session ${this.sessionId}:`, error);
      this.history = []; // Start fresh on error
    }
  }

  clearHistory(): void {
    this.history = [];
    console.log(`[History] Cleared chat history for session: ${this.sessionId}`);
  }

  getSummary(): string {
    const totalMessages = this.history.length;
    const humanMessages = this.history.filter(msg => msg.role === 'human').length;
    const assistantMessages = this.history.filter(msg => msg.role === 'assistant').length;
    const statusMessages = this.history.filter(msg => msg.role === 'status' || msg.role === 'build' || msg.role === 'subtask').length;
    
    return `Session: ${this.sessionId} | Total: ${totalMessages} | Human: ${humanMessages} | Assistant: ${assistantMessages} | Status: ${statusMessages}`;
  }

  printHistory(): void {
    console.log('\n' + '='.repeat(60));
    console.log(`CHAT HISTORY - ${this.getSummary()}`);
    console.log('='.repeat(60));

    this.history.forEach((msg, index) => {
      const timestamp = msg.timestamp.toLocaleTimeString();
      const role = msg.role.toUpperCase().padEnd(9);
      const content = msg.content.length > 100 ? msg.content.substring(0, 100) + '...' : msg.content;
      console.log(`${index + 1}. [${timestamp}] ${role}: ${content}`);
      if (msg.stepId) console.log(`    StepID: ${msg.stepId}, Status: ${msg.status}`);
      console.log('-'.repeat(60));
    });
  }
}
