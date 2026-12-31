import mongoose, { Schema, Document, Model } from 'mongoose';

export type TaskStatus = 'todo' | 'in_progress' | 'done' | 'blocked';

export interface ITask extends Document {
  projectId: mongoose.Types.ObjectId;
  taskId: number; // This maps to your current 'id'
  title: string;
  description: string;
  status: TaskStatus;
  dependencies: number[];
  order: number; // To maintain the specific array order
  createdAt: Date;
  updatedAt: Date;
}

const TaskSchema = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, ref: 'ProjectMetadata', required: true, index: true },
    taskId: { type: Number, required: true }, // 1, 2, 3...
    title: { type: String, required: true },
    description: { type: String, default: '' },
    status: { 
      type: String, 
      enum: ['todo', 'in_progress', 'done', 'blocked'], 
      default: 'todo' 
    },
    dependencies: [{ type: Number }], // Integer dependencies
    order: { type: Number, default: 0 } // Keeps the list sorted
  },
  { timestamps: true }
);

// Compound index to ensure unique task IDs within a project
TaskSchema.index({ projectId: 1, taskId: 1 }, { unique: true });
TaskSchema.index({ projectId: 1, order: 1 });

export const Task: Model<ITask> = mongoose.models.Task || mongoose.model<ITask>('Task', TaskSchema);