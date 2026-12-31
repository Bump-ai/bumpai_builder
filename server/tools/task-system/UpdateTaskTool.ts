// File: server/tools/task-system/UpdateTaskTool.ts
import { TaskSystem } from './TaskSystem.js';

// Interface for the `options` object that can be passed during execution.
interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export class UpdateTaskTool {
  name = 'update_task';
  description = 'Modifies the title and/or description of an existing task.';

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
            description: 'The unique ID of the task to update.',
          },
          title: {
            type: 'string',
            description: 'The new title for the task.',
          },
          description: {
            type: 'string',
            description: 'The new description for the task.',
          },
        },
        required: ['id'],
      },
    };
  }

  async execute(params: { id: string; title?: string, description?: string }, options?: ToolCallOptions): Promise<string> {
    const { id, title, description } = params;
    if (!id) {
      throw new Error("A task ID must be provided.");
    }
    if (!title && !description) {
      throw new Error("Either a new title or a new description must be provided to update the task.");
    }

    try {
      const updates = {
        ...(title && { title }),
        ...(description && { description }),
      };

      // Pass the abortSignal down to the TaskSystem method.
      const updatedTask = await this.taskSystem.updateTask(id, updates, options?.abortSignal);
      return `Successfully updated task ${id}. New title: "${updatedTask.title}".`;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`[UpdateTaskTool] Error: ${errorMessage}`);
      throw new Error(`Failed to update task '${id}': ${errorMessage}`);
    }
  }
}