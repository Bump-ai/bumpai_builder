import { TaskSystem, TaskInput } from './TaskSystem.js';

interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export class CreateTasksTool {
  name = 'create_tasks';
  description = 'Creates multiple tasks at once. You must provide the tasks as a valid JSON string array.';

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
          // ✅ FIX: Change 'tasks' array to 'tasks_json' string
          tasks_json: {
            type: 'string',
            description: 'A JSON stringified array of task objects. Example: "[{\\"title\\": \\"Task 1\\", \\"description\\": \\"Desc\\"}]"',
          },
        },
        required: ['tasks_json'],
      },
    };
  }

  async execute(params: { tasks_json: string }, options?: ToolCallOptions): Promise<string> {
    try {
      // ✅ FIX: Parse the JSON string manually
      let tasks: TaskInput[];
      try {
        tasks = JSON.parse(params.tasks_json);
      } catch (e) {
        // Fallback: Try to clean common JSON hallucinations (like markdown blocks)
        const cleanJson = params.tasks_json.replace(/```json\n?|\n?```/g, '');
        tasks = JSON.parse(cleanJson);
      }

      if (!tasks || !Array.isArray(tasks) || tasks.length === 0) {
        throw new Error('No tasks provided. Please provide a JSON array of task objects.');
      }

      // Validate titles
      for (let i = 0; i < tasks.length; i++) {
        if (!tasks[i].title || tasks[i].title.trim() === '') {
          throw new Error(`Task at index ${i} is missing a title.`);
        }
      }

      const createdTasks = await this.taskSystem.createTasks(tasks, options?.abortSignal);
      const taskIds = createdTasks.map(t => t.id).join(', ');
      
      return `Successfully created ${createdTasks.length} tasks with IDs: ${taskIds}`;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error('[CreateTasksTool] Error:', errorMessage);
      throw new Error(`Failed to create tasks: ${errorMessage}`);
    }
  }
}