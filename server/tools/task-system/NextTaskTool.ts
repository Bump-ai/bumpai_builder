// File: server/tools/task-system/NextTaskTool.ts
import { TaskSystem } from './TaskSystem.js';

interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export class NextTaskTool {
  name = 'next_task';
  description = 'Identifies and returns the most appropriate task to work on next. If all tasks are complete, it will provide final instructions. Can also mark a previous task as complete.';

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
            completed_task_id: {
                type: 'string',
                description: 'Optional: The ID of the task that was just completed. If provided, it will be marked as "done".'
            }
        },
        required: [],
      },
    };
  }

  async execute(params: { completed_task_id?: string }, options?: ToolCallOptions): Promise<any> {
    try {
      // 1. Mark previous task as done if ID provided
      if (params.completed_task_id) {
          try {
              await this.taskSystem.setTaskStatus(params.completed_task_id, 'done');
          } catch (e) {
              console.warn(`[NextTaskTool] Warning: Failed to mark task ${params.completed_task_id} as done. It might not exist. Continuing...`);
          }
      }

      // 2. Get the next task
      // ✅ FIX: Removed options?.abortSignal
      const nextTask = await this.taskSystem.getNextTask();

      // --- MODIFIED ---
      // If there's no next task, we check our new flag.
      if (!nextTask) {
        // ✅ FIX: Removed options?.abortSignal
        const planWasInitialized = await this.taskSystem.isPlanInitialized();

        // If the main plan was initialized and is now finished, it's time to build.
        if (planWasInitialized) {
          // Check if build_project was already the last tool executed
          const lastToolExecuted = await this.taskSystem.getLastToolExecuted();

          if (lastToolExecuted === 'build_project') {
            console.log('[NextTaskTool] All tasks are done, but build_project was already executed. Returning completion message.');
            return "All development tasks are complete and the build has already been executed. Your application is ready!";
          }

          console.log('[NextTaskTool] All tasks are done and the plan was initialized. Triggering final build command.');
          // Reset the flag to false to prevent this message from repeating.
          // ✅ FIX: Removed options?.abortSignal (keep only 'false')
          await this.taskSystem.setPlanInitialized(false);

          // Return the special, directive message for the agent.
          return "All development tasks are complete. Execute the 'build_project' tool now to verify the application and fix any errors that arise. This is the final step.";
        } else {
          // If the plan wasn't initialized, return the original "no tasks" message.
          return "No actionable tasks are available right now. All tasks are either done, blocked by dependencies, or in progress. Use 'get_tasks' to review the current state.";
        }
      }
      // --- END MODIFIED ---

      // If there is a next task, return it as normal.
      return JSON.stringify(nextTask, null, 2);

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`[NextTaskTool] Error: ${errorMessage}`);
      throw new Error(`Failed to get the next task: ${errorMessage}`);
    }
  }
}