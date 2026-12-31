import mongoose, { Document, Schema } from 'mongoose';
import { RUNNER_REQUEST_STATES, type RunnerEnvironment, type RunnerRequestState, type RunnerType } from '../services/runners/RunnerTypes.js';

export interface IRunnerRequest extends Document {
  requestId: string;
  projectId: mongoose.Types.ObjectId;
  aiProjectId: mongoose.Types.ObjectId;
  userId: string;
  sessionId: string;
  workspaceId: mongoose.Types.ObjectId;
  environment: RunnerEnvironment;
  runnerType: RunnerType;
  requestedTemplateVersion: string;
  requestedTemplateDigest: string;
  requestedImageDigest: string;
  priority: number;
  idempotencyKey: string;
  state: RunnerRequestState;
  attempts: number;
  nextAttemptAt?: Date;
  queuedAt: Date;
  allocatingAt?: Date;
  readyAt?: Date;
  assignedRunnerId?: string;
  failureCode?: string;
  failureMessage?: string;
  expiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const RunnerRequestSchema = new Schema<IRunnerRequest>({
  requestId: { type: String, required: true, trim: true, maxlength: 80 },
  projectId: { type: Schema.Types.ObjectId, ref: 'ProjectMetadata', required: true },
  aiProjectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true },
  userId: { type: String, required: true, maxlength: 160 },
  sessionId: { type: String, required: true, maxlength: 80 },
  workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true },
  environment: { type: String, enum: ['dev', 'prod'], required: true },
  runnerType: { type: String, enum: ['vite', 'mobile'], required: true, default: 'vite' },
  requestedTemplateVersion: { type: String, required: true, maxlength: 80 },
  requestedTemplateDigest: { type: String, required: true, match: /^sha256:[a-f\d]{64}$/i },
  requestedImageDigest: { type: String, required: true, match: /^sha256:[a-f\d]{64}$/i },
  priority: { type: Number, required: true, min: 0, max: 1000, default: 100 },
  idempotencyKey: { type: String, required: true, maxlength: 256 },
  state: { type: String, enum: RUNNER_REQUEST_STATES, required: true, default: 'QUEUED' },
  attempts: { type: Number, required: true, min: 0, default: 0 },
  nextAttemptAt: Date,
  queuedAt: { type: Date, required: true, default: Date.now },
  allocatingAt: Date,
  readyAt: Date,
  assignedRunnerId: { type: String, maxlength: 80 },
  failureCode: { type: String, maxlength: 80 },
  failureMessage: { type: String, maxlength: 512 },
  // Live READY requests intentionally have no expiry. The TTL only cleans up
  // abandoned queue entries and terminal history after their retention window.
  expiresAt: Date
}, { timestamps: true, versionKey: false });

RunnerRequestSchema.index({ environment: 1, requestId: 1 }, { unique: true, name: 'runner_request_environment_id_unique' });
RunnerRequestSchema.index({ environment: 1, idempotencyKey: 1 }, { unique: true, name: 'runner_request_idempotency_unique' });
RunnerRequestSchema.index(
  { environment: 1, projectId: 1 },
  {
    unique: true,
    name: 'runner_request_one_live_per_project',
    partialFilterExpression: { state: { $in: ['QUEUED', 'ALLOCATING', 'READY'] } }
  }
);
RunnerRequestSchema.index({ environment: 1, state: 1, priority: -1, queuedAt: 1 }, { name: 'runner_request_queue' });
RunnerRequestSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'runner_request_expiry_ttl' });

const RunnerRequest = mongoose.models.RunnerRequest || mongoose.model<IRunnerRequest>('RunnerRequest', RunnerRequestSchema);
export default RunnerRequest;
