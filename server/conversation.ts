// File: server/conversation.ts
import { ChatHistoryManager } from './chat-history.js';

/**
 * Loads the conversation history for a given session ID from MongoDB.
 * Returns history in React-compatible format with proper filtering.
 */
export async function loadConversationHistory(sessionId: string, activeRequestId?: string): Promise<any[]> {
  try {
    console.log(`[Conversation] Loading history for session: ${sessionId}`);
    
    const chatHistory = new ChatHistoryManager(sessionId);
    await chatHistory.loadFromDatabase();
    
    // DEBUG: Log raw history from DB
    const rawHistory = chatHistory.getHistory();
    console.log(`[Conversation] [DEBUG] Raw DB History Length: ${rawHistory.length}`);
    rawHistory.forEach((msg, i) => {
        if (msg.files && msg.files.length > 0) {
            console.log(`[Conversation] [DEBUG] Msg ${i} has ${msg.files.length} files:`, JSON.stringify(msg.files));
        }
    });

    // Get React-compatible format
    const reactHistory = chatHistory.toReactFormat(activeRequestId);
    
    // DEBUG: Log React-compatible format
    console.log(`[Conversation] [DEBUG] React Format Length: ${reactHistory.length}`);

    // ✅ FIXED: Additional filtering to prevent empty messages
    const filteredHistory = reactHistory.filter(msg => {
      // Allow 'edits' messages to pass through since they don't use 'parts'
      if (msg.type === 'edits') return true;

      // Ensure message has valid structure
      if (!msg || !msg.parts || !Array.isArray(msg.parts) || msg.parts.length === 0) {
        return false;
      }
      
      // Ensure first part has valid text OR files exist
      const firstPart = msg.parts && msg.parts[0];
      const hasText = firstPart && firstPart.text && firstPart.text.trim() !== '';
      const hasFiles = msg.files && msg.files.length > 0;
      
      if (!hasText && !hasFiles) {
        return false;
      }
      
      return true;
    });
    
    console.log(`[Conversation] ✅ Loaded ${filteredHistory.length}/${reactHistory.length} valid messages for session: ${sessionId}`);
    return filteredHistory;
    
  } catch (error) {
    console.error(`[Conversation] ❌ Error loading conversation history for session ${sessionId}:`, error);
    return []; // Return empty array on error
  }
}

/**
 * Saves the conversation history for a given session ID to MongoDB.
 * Note: This is now handled automatically by ChatHistoryManager.
 * This function is kept for backward compatibility.
 */
export async function saveConversationHistory(sessionId: string, history: any[]): Promise<void> {
  console.log(`[Conversation] History saving is now managed by ChatHistoryManager for session: ${sessionId}`);
  console.log(`[Conversation] Received ${history.length} messages (will be saved automatically by ChatHistoryManager)`);
  
  // Note: The ChatHistoryManager handles saving automatically in the new system.
  // This function is maintained for compatibility but doesn't need to do anything
  // as the new system saves after each message addition.
}

/**
 * Clear conversation history for a session
 */
export async function clearConversationHistory(sessionId: string): Promise<void> {
  try {
    console.log(`[Conversation] Clearing history for session: ${sessionId}`);
    
    const chatHistory = new ChatHistoryManager(sessionId);
    await chatHistory.loadFromDatabase();
    chatHistory.clearHistory();
    await chatHistory.saveToDatabase();
    
    console.log(`[Conversation] ✅ Cleared conversation history for session: ${sessionId}`);
  } catch (error) {
    console.error(`[Conversation] ❌ Error clearing conversation history for session ${sessionId}:`, error);
    throw error;
  }
}

/**
 * Get conversation summary for a session
 */
export async function getConversationSummary(sessionId: string): Promise<string> {
  try {
    const chatHistory = new ChatHistoryManager(sessionId);
    await chatHistory.loadFromDatabase();
    return chatHistory.getSummary();
  } catch (error) {
    console.error(`[Conversation] ❌ Error getting conversation summary for session ${sessionId}:`, error);
    return `Session: ${sessionId} | Error loading summary`;
  }
}

/**
 * Get recent messages for a session (useful for debugging)
 */
export async function getRecentMessages(sessionId: string, limit: number = 10): Promise<any[]> {
  try {
    const chatHistory = new ChatHistoryManager(sessionId);
    await chatHistory.loadFromDatabase();
    
    const recentHistory = chatHistory.getRecentHistory(limit);
    return recentHistory.map(msg => ({
      role: msg.role,
      content: msg.content,
      timestamp: msg.timestamp,
      stepId: msg.stepId,
      status: msg.status
    }));
    
  } catch (error) {
    console.error(`[Conversation] ❌ Error getting recent messages for session ${sessionId}:`, error);
    return [];
  }
}
