// File: server/tools/task-system/RemoveTaskTool.ts
import { TaskSystem } from './TaskSystem.js';

// Interface for the `options` object that can be passed during execution.
interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export class RemoveTaskTool {
  name = 'remove_task';
  description = 'Removes a specific task by its ID from the project task list.';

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
        properties: {
          id: {
            type: 'string',
            description: 'The ID of the task to remove',
          },
        },
        required: ['id'],
      },
    };
  }

  async execute(params: { id: string }, options?: ToolCallOptions): Promise<string> {
    try {
      const { id } = params;

      if (!id || id.trim() === '') {
        throw new Error('Task ID cannot be empty');
      }

      // Pass the abortSignal down to the TaskSystem method.
      const removed = await this.taskSystem.removeTask(id, options?.abortSignal);

      if (removed) {
        return `Successfully removed task with ID ${id}`;
      } else {
        // This is a valid outcome, not an error.
        return `Task with ID ${id} not found`;
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error('[RemoveTaskTool] Error:', errorMessage);
      throw new Error(`Failed to remove task: ${errorMessage}`);
    }
  }
}