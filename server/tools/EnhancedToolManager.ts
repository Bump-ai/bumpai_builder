// File: server/tools/EnhancedToolManager.ts
import { ToolManager } from './ToolManager.js';
import { EventEmitter } from 'events';
import { createPathResolver } from '../utils/pathUtils.js';
import { logEnhancedToolManager, errorEnhancedToolManager } from '../utils/FileLogger.js';
import { ViteServerManager } from '../services/vite/ViteServerManager.js';
import { DynamicStructuredTool } from '@langchain/core/tools';
import { toolParameterSchema } from './toolParameterSchema.js';
import { ChatHistoryManager } from '../chat-history.js';
import type { SupabaseExampleImportCapability } from '../services/supabase/SupabaseExampleImport.js';
import type { GenerationDatabaseMode } from '../services/supabase/generation-policy.js';

type PathResolver = ReturnType<typeof createPathResolver>;

// ✅ FIX: Update interface to match ToolManager's expectations
interface ToolCallOptions {
  toolCallId: string; // Changed from string | undefined to string
  abortSignal?: AbortSignal;
  messages: any[]; // Added required property
}

export class EnhancedToolManager extends EventEmitter {
  public baseToolManager: ToolManager;
  
  constructor(
    workingDir: string,
    scheduleWebBuild: (sessionId: string, projectId: string, projectRoot: string, modifiedFiles: string[], chatHistory: ChatHistoryManager, retry?: boolean) => Promise<void>,
    scheduleApkBuild: (sessionId: string, chatHistory: ChatHistoryManager) => Promise<void>,
    getChatHistory: () => ChatHistoryManager,
    sessionId: string,
    pathResolver?: PathResolver,
    viteServerManager?: ViteServerManager,
    requestingUserId?: string,
    exampleImportCapability?: SupabaseExampleImportCapability,
    approvedPlanBuild = false,
    databaseMode: GenerationDatabaseMode = 'bump',
  ) {
    super();

    this.baseToolManager = new ToolManager(
      workingDir,
      scheduleWebBuild,
      scheduleApkBuild,
      getChatHistory,
      sessionId,
      pathResolver,
      viteServerManager,
      requestingUserId,
      exampleImportCapability,
      approvedPlanBuild,
      databaseMode,
    );
    
    logEnhancedToolManager(`[EnhancedToolManager] Instantiated for session: ${sessionId}.`);
  }

  async initialize(): Promise<void> {
    await this.baseToolManager.initialize();
    logEnhancedToolManager(`[EnhancedToolManager] Initialization complete.`);
  }

  public getLangGraphTools(): DynamicStructuredTool[] {
    const toolDeclarations = this.baseToolManager.getGeminiFunctionDeclarations();

    return toolDeclarations.map(toolDecl => {
      const zodSchema = toolParameterSchema(toolDecl.parameters || { type: 'object', properties: {} });

      return new DynamicStructuredTool({
        name: toolDecl.name,
        description: toolDecl.description,
        schema: zodSchema,
        func: async (args, runManager, config) => {
          try {
            const signal = config?.signal;
            
            if (signal?.aborted) {
                throw new Error('AbortError');
            }

            // ✅ FIX: Construct options object with all required properties
            const options: ToolCallOptions = {
              toolCallId: config?.runId?.toString() || 'unknown_id', // Ensure string
              abortSignal: signal,
              messages: [] // Provide empty array as LangGraph handles message state separately
            };

            const result = await this.baseToolManager.executeTool(toolDecl.name, args || {}, options);
            
            if (typeof result === 'object' && result !== null) {
              return JSON.stringify(result, null, 2);
            }
            return String(result);
          } catch (error: any) {
            if (error.message.includes('AbortError')) {
                throw error;
            }
            errorEnhancedToolManager(`[LangGraph Tool Execution] Error in '${toolDecl.name}':`, error);
            return `Tool execution failed: ${(error as Error).message}`;
          }
        },
      });
    });
  }

  public getTool(name: string): any { return this.baseToolManager.getTool(name); }
  public getTools(): any[] { return this.baseToolManager.getTools(); }
  public getToolNames(): string[] { return this.baseToolManager.getToolNames(); }
  public getGeminiFunctionDeclarations(): any[] { return this.baseToolManager.getGeminiFunctionDeclarations(); }

  public cleanup(): void {
    logEnhancedToolManager('[EnhancedToolManager] Cleaning up resources');
    this.baseToolManager.cleanup();
  }
}
