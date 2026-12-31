// File: server/tools/task-system/GetTaskTool.ts
import { TaskSystem } from './TaskSystem.js';

// Interface for the `options` object that can be passed during execution.
interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export class GetTaskTool {
  name = 'get_task';
  description = 'Retrieves the full details for a single task by its ID.';
  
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
            description: 'The unique ID of the task to retrieve.',
          },
        },
        required: ['id'],
      },
    };
  }

  async execute(params: { id: string }, options?: ToolCallOptions): Promise<any> {
    const { id } = params;
    if (!id) {
        throw new Error("Task ID must be provided.");
    }
    
    try {
      // ✅ FIX: Removed options?.abortSignal argument
      const task = await this.taskSystem.getTask(id);
      
      if (!task) {
        // A "not found" result is a valid response, not an error.
        return `Error: No task found with ID '${id}'.`;
      }
      // Return the task object as a JSON string for the AI to parse.
      return JSON.stringify(task, null, 2);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`[GetTaskTool] Error: ${errorMessage}`);
      throw new Error(`Failed to get task '${id}': ${errorMessage}`);
    }
  }
}