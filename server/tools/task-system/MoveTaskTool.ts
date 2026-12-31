// File: server/tools/task-system/MoveTaskTool.ts
import { TaskSystem } from './TaskSystem.js';

// Interface for the `options` object that can be passed during execution.
interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export class MoveTaskTool {
  name = 'move_task';
  description = 'Moves a task to a new position (index) in the task list.';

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
            description: 'The unique ID of the task to move.',
          },
          newIndex: {
            type: 'number',
            description: 'The new zero-based index for the task in the list.',
          },
        },
        required: ['id', 'newIndex'],
      },
    };
  }

  async execute(params: { id: string; newIndex: number }, options?: ToolCallOptions): Promise<string> {
    const { id, newIndex } = params;
    if (!id || typeof newIndex !== 'number') {
      throw new Error("Both a task ID and a numeric new index must be provided.");
    }

    try {
      // Pass the abortSignal down to the TaskSystem method.
      await this.taskSystem.moveTask(id, newIndex, options?.abortSignal);
      return `Successfully moved task ${id} to position ${newIndex}.`;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`[MoveTaskTool] Error: ${errorMessage}`);
      throw new Error(`Failed to move task '${id}': ${errorMessage}`);
    }
  }
}