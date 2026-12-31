import mongoose, { Document, Schema } from 'mongoose';
import type { RunnerEnvironment } from '../services/runners/RunnerTypes.js';

export interface IRunnerCapacity extends Document {
  environment: RunnerEnvironment;
  used: number;
  hardLimit: number;
  reconciliationGeneration: number;
  reconciledAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const RunnerCapacitySchema = new Schema<IRunnerCapacity>({
  environment: { type: String, enum: ['dev', 'prod'], required: true, unique: true },
  used: { type: Number, required: true, min: 0, default: 0 },
  hardLimit: { type: Number, required: true, min: 1 },
  reconciliationGeneration: { type: Number, required: true, min: 0, default: 0 },
  reconciledAt: Date
}, { timestamps: true, versionKey: false });

const RunnerCapacity = mongoose.models.RunnerCapacity || mongoose.model<IRunnerCapacity>('RunnerCapacity', RunnerCapacitySchema);
export default RunnerCapacity;
