// File: server/tools/task-system/TaskSystem.ts
import mongoose from 'mongoose';
import { Mutex } from 'async-mutex';
import { Task, ITask, TaskStatus } from '../../models/Task.mongoose.js';
import ProjectMetadata from '../../models/ProjectMetadata.mongoose.js';

export type { TaskStatus };

export interface Task {
  id: number;
  title: string;
  description: string;
  status: TaskStatus;
  dependencies?: number[];
  createdAt?: Date;
  updatedAt?: Date;
}

export interface TaskInput {
  title: string;
  description?: string;
  dependencies?: number[];
}

export interface TaskUpdateInput {
    title?: string;
    description?: string;
}

export class TaskSystem {
  private projectId: string;
  
  // ✅ LOCKING: Prevents race conditions on ID generation
  private readonly mutex = new Mutex();
  
  // ✅ NOTIFICATIONS: Callback for real-time UI updates
  private onUpdateCallback?: (tasks: Task[]) => void;
  
  constructor(projectId: string) {
    if (!mongoose.Types.ObjectId.isValid(projectId)) {
      throw new Error(`Invalid Project ID: ${projectId}`);
    }
    this.projectId = projectId;
  }

  public static async create(projectId: string): Promise<TaskSystem> {
    return new TaskSystem(projectId);
  }

  public setUpdateCallback(callback: (tasks: Task[]) => void) {
    this.onUpdateCallback = callback;
  }

  private async triggerUpdate() {
    if (this.onUpdateCallback) {
      try {
        const tasks = await this.getTasks(); 
        console.log(`[TaskSystem] 📡 Broadcasting ${tasks.length} tasks`);
        this.onUpdateCallback(tasks);
      } catch (e) {
        // Swallow notification errors so the AI flow doesn't crash
        console.error(`[TaskSystem] ⚠️ Failed to broadcast update (non-fatal):`, e);
      }
    }
  }

  private mapDocToTask(doc: ITask): Task {
    return {
      id: doc.taskId,
      title: doc.title,
      description: doc.description,
      status: doc.status,
      dependencies: doc.dependencies,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt
    };
  }

  // --- READ OPERATIONS (Fast, no lock needed) ---

  public async getTasks(): Promise<Task[]> {
    const docs = await Task.find({ projectId: this.projectId }).sort({ order: 1 }).lean();
    return docs.map(this.mapDocToTask);
  }

  public async getTask(id: string): Promise<Task | undefined> {
    const numericId = parseInt(id, 10);
    if (isNaN(numericId)) throw new Error('Task ID must be a number');

    const doc = await Task.findOne({ projectId: this.projectId, taskId: numericId }).lean();
    return doc ? this.mapDocToTask(doc) : undefined;
  }

  public async getNextTask(): Promise<Task | null> {
    const doc = await Task.findOne({ projectId: this.projectId, status: 'todo' })
      .sort({ order: 1 }) 
      .lean();
    return doc ? this.mapDocToTask(doc) : null;
  }

  public async isPlanInitialized(): Promise<boolean> {
    const project = await ProjectMetadata.findOne({ aiProjectId: this.projectId }).select('planInitialized').lean();
    return project?.planInitialized || false;
  }

  public async getLastToolExecuted(): Promise<string | undefined> {
    const project = await ProjectMetadata.findOne({ aiProjectId: this.projectId }).select('lastToolExecuted').lean();
    return project?.lastToolExecuted;
  }

  public async setLastToolExecuted(toolName: string): Promise<void> {
    await ProjectMetadata.updateOne({ aiProjectId: this.projectId }, { $set: { lastToolExecuted: toolName } });
  }

  // --- WRITE OPERATIONS (Locked) ---

  public async setPlanInitialized(status: boolean): Promise<void> {
    return this.mutex.runExclusive(async () => {
      await ProjectMetadata.updateOne({ aiProjectId: this.projectId }, { $set: { planInitialized: status } });
    });
  }

  public async addTask(title: string, description?: string, signal?: AbortSignal): Promise<Task> {
    return this.mutex.runExclusive(async () => {
      // 1. Get current Max ID and Order
      const lastTask = await Task.findOne({ projectId: this.projectId }).sort({ taskId: -1 });
      const lastOrder = await Task.findOne({ projectId: this.projectId }).sort({ order: -1 });
      
      const nextId = (lastTask?.taskId || 0) + 1;
      const nextOrder = (lastOrder?.order || 0) + 1;

      const newTask = await Task.create({
        projectId: this.projectId,
        taskId: nextId,
        title,
        description: description || '',
        status: 'todo',
        dependencies: [],
        order: nextOrder
      });

      await this.triggerUpdate();
      return this.mapDocToTask(newTask);
    });
  }

  public async createTasks(taskInputs: TaskInput[], signal?: AbortSignal): Promise<Task[]> {
    return this.mutex.runExclusive(async () => {
      if (!taskInputs || taskInputs.length === 0) {
          throw new Error('No task inputs provided');
      }

      console.log(`[TaskSystem] Creating ${taskInputs.length} tasks...`);

      // 1. Calculate starting points
      const lastTask = await Task.findOne({ projectId: this.projectId }).sort({ taskId: -1 });
      const lastOrder = await Task.findOne({ projectId: this.projectId }).sort({ order: -1 });
      
      let currentId = (lastTask?.taskId || 0) + 1;
      let currentOrder = (lastOrder?.order || 0) + 1;

      // 2. Map
      const tasksToCreate = taskInputs.map((input) => ({
          projectId: this.projectId,
          taskId: currentId++,
          title: input.title,
          description: input.description || '',
          status: 'todo' as TaskStatus,
          dependencies: input.dependencies || [],
          order: currentOrder++
      }));

      // 3. Insert
      const docs = await Task.insertMany(tasksToCreate);
      console.log(`[TaskSystem] ✅ Successfully inserted ${docs.length} tasks`);
      
      // 4. Broadcast
      await this.triggerUpdate();
      return docs.map(doc => this.mapDocToTask(doc as any));
    });
  }

  public async updateTask(id: string, updates: TaskUpdateInput, signal?: AbortSignal): Promise<Task> {
    return this.mutex.runExclusive(async () => {
      const numericId = parseInt(id, 10);
      
      const doc = await Task.findOneAndUpdate(
        { projectId: this.projectId, taskId: numericId },
        { ...updates, updatedAt: new Date() },
        { returnDocument: 'after' }
      ).lean();

      if (!doc) throw new Error(`Task with ID '${id}' not found`);
      
      await this.triggerUpdate();
      return this.mapDocToTask(doc);
    });
  }

  public async setTaskStatus(id: string, status: TaskStatus, signal?: AbortSignal): Promise<Task> {
    return this.mutex.runExclusive(async () => {
      console.log(`[TaskSystem] Status change: ID ${id} -> ${status}`);
      const numericId = parseInt(id, 10);

      const doc = await Task.findOneAndUpdate(
        { projectId: this.projectId, taskId: numericId },
        { status, updatedAt: new Date() },
        { returnDocument: 'after' }
      ).lean();

      if (!doc) throw new Error(`Task with ID '${id}' not found`);

      await this.triggerUpdate();
      return this.mapDocToTask(doc);
    });
  }

  public async removeTask(id: string, signal?: AbortSignal): Promise<boolean> {
    return this.mutex.runExclusive(async () => {
      const numericId = parseInt(id, 10);

      const result = await Task.deleteOne({ projectId: this.projectId, taskId: numericId });
      
      // Re-normalize orders to fill gaps
      if (result.deletedCount === 1) {
          const remainingTasks = await Task.find({ projectId: this.projectId }).sort({ order: 1 });
          const bulkOps = remainingTasks.map((t, index) => ({
              updateOne: { filter: { _id: t._id }, update: { order: index } }
          }));
          if (bulkOps.length > 0) await Task.bulkWrite(bulkOps);
      }
      
      await this.triggerUpdate();
      return result.deletedCount === 1;
    });
  }

  public async removeAllTasks(signal?: AbortSignal): Promise<void> {
    return this.mutex.runExclusive(async () => {
      console.log(`[TaskSystem] Removing ALL tasks`);
      await Task.deleteMany({ projectId: this.projectId });
      
      await this.triggerUpdate();
    });
  }

  public async moveTask(id: string, newIndex: number, signal?: AbortSignal): Promise<void> {
    return this.mutex.runExclusive(async () => {
      const numericId = parseInt(id, 10);

      // 1. Fetch all
      const allTasks = await Task.find({ projectId: this.projectId })
        .sort({ order: 1 })
        .select('_id taskId order')
        .lean();

      const oldIndex = allTasks.findIndex(t => t.taskId === numericId);
      if (oldIndex === -1) throw new Error(`Task with ID '${id}' not found.`);
      if (newIndex < 0 || newIndex >= allTasks.length) throw new Error(`New index ${newIndex} out of bounds.`);

      // 2. Reorder in memory
      const [movedItem] = allTasks.splice(oldIndex, 1);
      allTasks.splice(newIndex, 0, movedItem);

      // 3. Write back new orders
      const bulkOps = allTasks.map((task, index) => {
        return {
          updateOne: {
            filter: { _id: task._id },
            update: { order: index }
          }
        };
      });

      if (bulkOps.length > 0) {
        await Task.bulkWrite(bulkOps);
      }

      await this.triggerUpdate();
    });
  }
}
