// File: server/tools/ListFilesTool.ts
import * as path from 'path';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import { logListFilesTool, errorListFilesTool } from '../utils/FileLogger.js';

interface ExecuteParams {
  path?: string;
  recursive?: boolean;
}

interface ToolCallOptions {
  toolCallId: string;
  messages: any[];
  abortSignal?: AbortSignal;
}

export class ListFilesTool {
  name = 'list_files';
  description = 'Lists files and directories at a given path, with an option for recursive listing.';
  private projectId: string;

  constructor(workingDir: string) {
    // Extract Project ID from the working directory path
    // Format is usually: .../projects/user-xyz/project-{id}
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
            description: 'The directory path to list. Defaults to the project root (`.`).'
          },
          recursive: {
            type: 'boolean',
            description: 'Whether to list contents of subdirectories recursively. Defaults to false.',
            default: false
          }
        },
        required: []
      }
    };
  }

  async execute(params: ExecuteParams, options?: ToolCallOptions): Promise<string> {
    const { path: relativePath = '.', recursive = false } = params;
    logListFilesTool(`[ListFilesTool] EXECUTE START - Path: ${relativePath}, Recursive: ${recursive}, Project: ${this.projectId}`);

    try {
      if (options?.abortSignal?.aborted) {
        throw new Error('Operation aborted');
      }

      // ✅ REMOTE CALL
      const files = await RemoteExecutionService.listFiles(this.projectId, relativePath, recursive);

      // Format the output (Agent returns raw array of paths)
      if (files.length === 0) {
        return `Listing for: ${relativePath}\n\n(Empty directory)`;
      }

      const output = `Listing for: ${relativePath}\n\n${files.join('\n')}`;
      logListFilesTool(`[ListFilesTool] SUCCESS - Listed ${files.length} items.`);
      return output;

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      errorListFilesTool(`[ListFilesTool] ERROR - ${errorMessage}`);
      throw error;
    }
  }
}