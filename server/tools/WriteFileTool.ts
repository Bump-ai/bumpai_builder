// File: server/tools/WriteFileTool.ts
import * as path from 'path';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import { logWriteFileTool, errorWriteFileTool } from '../utils/FileLogger.js';

interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export class WriteFileTool {
  name = 'create_file';
  description = 'Create a new file or overwrite an existing file with the provided content.';
  private projectId: string;
  
  constructor(workingDir: string) {
    const folderName = path.basename(workingDir);
    this.projectId = folderName.replace('project-', '');
  }

  toGeminiFunction() {
    return {
      name: this.name,
      description: this.description,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'The path where the file should be created' },
          content: { type: 'string', description: 'The content to write to the file' }
        },
        required: ['path', 'content']
      }
    };
  }

  async execute(params: { path: string; content: string }, options?: ToolCallOptions): Promise<string> {
    const { path: filePath, content } = params;
    logWriteFileTool(`[WriteFileTool] EXECUTE START - File: ${filePath}, Project: ${this.projectId}`);

    if (!filePath || content === undefined) throw new Error('Path and content are required');

    try {
      if (options?.abortSignal?.aborted) throw new Error('Operation aborted');

      // ✅ REMOTE CALL
      // The Agent handles creating directories recursively automatically
      await RemoteExecutionService.writeFile(this.projectId, filePath, content);
      
      logWriteFileTool(`[WriteFileTool] SUCCESS - Wrote ${content.length} characters.`);
      return `Successfully created/updated file '${filePath}'.`;
      
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      errorWriteFileTool(`[WriteFileTool] ERROR - ${errorMessage}`);
      throw error;
    }
  }
}