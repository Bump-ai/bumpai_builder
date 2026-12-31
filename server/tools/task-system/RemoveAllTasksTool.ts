// File: server/tools/task-system/RemoveAllTasksTool.ts
import { TaskSystem } from './TaskSystem.js';

// Interface for the `options` object that can be passed during execution.
interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export class RemoveAllTasksTool {
  name = 'remove_all_tasks';
  description = 'Removes all tasks from the project. This is a destructive action that clears the entire task list. Use with caution.';

  private taskSystem: TaskSystem;

  constructor(taskSystem: TaskSystem) {
    this.taskSystem = taskSystem;
  }

  toGeminiFunction() {
    return {
      name: this.name,
      description: this.description,
      parameters: {
        type: 'object',
        properties: {},
        required: [],
      },
    };
  }

  async execute(params: {}, options?: ToolCallOptions): Promise<string> {
    try {
      // Pass the abortSignal down to the TaskSystem method.
      await this.taskSystem.removeAllTasks(options?.abortSignal);
      
      return 'Successfully removed all tasks. The task list is now empty.';
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error('[RemoveAllTasksTool] Error:', errorMessage);
      throw new Error(`Failed to remove all tasks: ${errorMessage}`);
    }
  }
}