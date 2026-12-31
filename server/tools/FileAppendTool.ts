// File: server/tools/FileAppendTool.ts
import * as path from 'path';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import { logFileAppendTool, errorFileAppendTool } from '../utils/FileLogger.js';

interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export class FileAppendTool {
  name = 'append_to_file';
  description = 'Append content to the end of an existing file.';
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
          path: {
            type: 'string',
            description: 'The path to the file.'
          },
          content: {
            type: 'string',
            description: 'The content to append.'
          }
        },
        required: ['path', 'content']
      }
    };
  }

  async execute(params: { path: string; content: string }, options?: ToolCallOptions): Promise<string> {
    const { path: filePath, content } = params;
    logFileAppendTool(`[FileAppendTool] EXECUTE START - File: ${filePath}, Project: ${this.projectId}`);

    if (!filePath || typeof filePath !== 'string') {
      throw new Error('File path is required');
    }
    if (!content) {
      throw new Error('Content is required');
    }

    try {
      if (options?.abortSignal?.aborted) throw new Error('Operation aborted');

      // 1. Read existing content remotely
      let existingContent = '';
      try {
        existingContent = await RemoteExecutionService.readFile(this.projectId, filePath);
      } catch (e: any) {
        // If file doesn't exist, we can either error or create it. 
        // Standard append usually creates if missing, but let's be strict or flexible depending on preference.
        // Let's assume we create if missing to be helpful.
        console.log(`[FileAppendTool] File not found, creating new: ${filePath}`);
      }

      // 2. Append
      const newContent = existingContent + content;

      // 3. Write back remotely
      await RemoteExecutionService.writeFile(this.projectId, filePath, newContent);

      logFileAppendTool(`[FileAppendTool] SUCCESS - Appended ${content.length} characters.`);
      return `Successfully appended to file '${filePath}'.`;

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      errorFileAppendTool(`[FileAppendTool] ERROR - ${errorMessage}`);
      throw error;
    }
  }
}