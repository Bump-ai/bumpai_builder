import mongoose, { Document, Schema } from 'mongoose';
import type { RunnerEnvironment } from '../services/runners/RunnerTypes.js';

export interface IRunnerAdmission extends Document {
  environment: RunnerEnvironment;
  admitted: number;
  hardLimit: number;
  reconciledAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const RunnerAdmissionSchema = new Schema<IRunnerAdmission>({
  environment: { type: String, enum: ['dev', 'prod'], required: true, unique: true },
  admitted: { type: Number, required: true, min: 0, default: 0 },
  hardLimit: { type: Number, required: true, min: 1 },
  reconciledAt: Date
}, { timestamps: true, versionKey: false });

const RunnerAdmission = mongoose.models.RunnerAdmission ||
  mongoose.model<IRunnerAdmission>('RunnerAdmission', RunnerAdmissionSchema);
export default RunnerAdmission;
