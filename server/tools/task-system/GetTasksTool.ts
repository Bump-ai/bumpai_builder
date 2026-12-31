// File: server/tools/task-system/GetTasksTool.ts
import { TaskSystem } from './TaskSystem.js';

// Interface for the `options` object that can be passed during execution.
interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export class GetTasksTool {
  name = 'get_tasks';
  description = 'Retrieves the complete list of all current tasks, including their IDs, titles, statuses, and dependencies.';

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

  async execute(params: {}, options?: ToolCallOptions): Promise<any> {
    try {
      // ✅ FIX: Removed options?.abortSignal as getTasks() takes no arguments
      const tasks = await this.taskSystem.getTasks();
      
      if (tasks.length === 0) {
        return "The task list is currently empty. You can start by creating a plan.";
      }
      // Return the tasks as a JSON string for the AI to easily parse.
      return JSON.stringify(tasks, null, 2);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`[GetTasksTool] Error: ${errorMessage}`);
      throw new Error(`Failed to get tasks: ${errorMessage}`);
    }
  }
}