// File: server/tools/task-system/AddTaskTool.ts
import { TaskSystem } from './TaskSystem.js';

// Interface for the `options` object that can be passed during execution.
interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export class AddTaskTool {
  name = 'add_task';
  description = 'Adds a new task to the project task list with a title and optional description.';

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
          title: {
            type: 'string',
            description: 'The title of the task',
          },
          description: {
            type: 'string',
            description: 'Optional description providing details about the task',
          },
        },
        required: ['title'],
      },
    };
  }

  async execute(params: { title: string; description?: string }, options?: ToolCallOptions): Promise<string> {
    try {
      const { title, description } = params;
      
      if (!title || title.trim() === '') {
        return 'Error: Task title cannot be empty';
      }

      // Pass the abortSignal down to the TaskSystem method.
      const newTask = await this.taskSystem.addTask(title, description, options?.abortSignal);

      return `Successfully added task with ID ${newTask.id}: "${newTask.title}"`;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error('[AddTaskTool] Error:', errorMessage);
      // Re-throw the error for the agent engine to handle.
      throw new Error(`Failed to add task: ${errorMessage}`);
    }
  }
}