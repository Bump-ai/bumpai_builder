// File: server/tools/ReadFileTool.ts
import * as path from 'path';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import { logReadFileToolFixed, errorReadFileToolFixed } from '../utils/FileLogger.js';

interface ExecuteParams {
  path: string;
}

interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export class ReadFileTool {
  name = 'read_file';
  description = 'Read the contents of a file. Provide the file path as input.';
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
          path: { type: 'string', description: 'The path to the file to read' }
        },
        required: ['path']
      }
    };
  }

  async execute(params: ExecuteParams, options?: ToolCallOptions): Promise<string> {
    const { path: filePath } = params;
    logReadFileToolFixed(`[ReadFileTool] EXECUTE START - File: ${filePath}, Project: ${this.projectId}`);

    if (!filePath) throw new Error('File path is required');

    try {
      if (options?.abortSignal?.aborted) throw new Error('Operation aborted');

      // ✅ REMOTE CALL
      const content = await RemoteExecutionService.readFile(this.projectId, filePath);
      
      logReadFileToolFixed(`[ReadFileTool] SUCCESS - Read ${content.length} characters.`);
      return content;

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      errorReadFileToolFixed(`[ReadFileTool] ERROR - ${errorMessage}`);
      throw error;
    }
  }
}