import mongoose, { Document, Schema } from 'mongoose';
import { RUNNER_STATES, type RunnerEnvironment, type RunnerPoolClass, type RunnerState, type RunnerType } from '../services/runners/RunnerTypes.js';

export interface IRunnerInstance extends Document {
  runnerId: string;
  environment: RunnerEnvironment;
  runnerType: RunnerType;
  state: RunnerState;
  poolClass: RunnerPoolClass;
  serviceName: string;
  namespace: string;
  revisionName?: string;
  podUid?: string;
  nodeName?: string;
  zone?: string;
  projectId?: mongoose.Types.ObjectId;
  runnerRequestId?: mongoose.Types.ObjectId;
  claimedForBuild?: boolean;
  leaseVersion: number;
  leaseOwner?: string;
  leaseExpiresAt?: Date;
  credentialCiphertext: string;
  credentialIv: string;
  credentialTag: string;
  credentialKeyVersion: string;
  imageDigest: string;
  templateVersion: string;
  templateDigest: string;
  agentVersion: string;
  bootId?: string;
  claimPreparedAt?: Date;
  restoreNonce?: string;
  restoreGeneration?: string;
  restoreChecksum?: string;
  warmingAt?: Date;
  readyAt?: Date;
  claimedAt?: Date;
  activeAt?: Date;
  idleSince?: Date;
  lastHealthAt?: Date;
  threadCount?: number;
  lastActivityAt?: Date;
  drainStartedAt?: Date;
  terminatedAt?: Date;
  capacityReservationActive: boolean;
  retryCount: number;
  lastErrorCode?: string;
  lastErrorMessage?: string;
  terminationReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const RunnerInstanceSchema = new Schema<IRunnerInstance>({
  runnerId: { type: String, required: true, trim: true, maxlength: 80 },
  environment: { type: String, enum: ['dev', 'prod'], required: true },
  runnerType: { type: String, enum: ['vite', 'mobile'], required: true, default: 'vite' },
  state: { type: String, enum: RUNNER_STATES, required: true, default: 'PROVISIONING' },
  poolClass: { type: String, enum: ['stable', 'burst'], required: true, default: 'stable' },
  serviceName: { type: String, required: true, trim: true, maxlength: 63 },
  namespace: { type: String, required: true, trim: true, maxlength: 63 },
  revisionName: { type: String, maxlength: 253 },
  podUid: { type: String, maxlength: 128 },
  nodeName: { type: String, maxlength: 253 },
  zone: { type: String, maxlength: 80 },
  projectId: { type: Schema.Types.ObjectId, ref: 'ProjectMetadata' },
  runnerRequestId: { type: Schema.Types.ObjectId, ref: 'RunnerRequest' },
  claimedForBuild: Boolean,
  leaseVersion: { type: Number, required: true, min: 1, default: 1 },
  leaseOwner: { type: String, maxlength: 128 },
  leaseExpiresAt: { type: Date },
  credentialCiphertext: { type: String, required: true, select: false },
  credentialIv: { type: String, required: true, select: false },
  credentialTag: { type: String, required: true, select: false },
  credentialKeyVersion: { type: String, required: true, maxlength: 32, select: false },
  imageDigest: { type: String, required: true, match: /^sha256:[a-f\d]{64}$/i },
  templateVersion: { type: String, required: true, maxlength: 80 },
  templateDigest: { type: String, required: true, match: /^sha256:[a-f\d]{64}$/i },
  agentVersion: { type: String, required: true, maxlength: 80 },
  bootId: { type: String, maxlength: 128 },
  claimPreparedAt: Date,
  restoreNonce: { type: String, maxlength: 128, select: false },
  restoreGeneration: { type: String, maxlength: 64 },
  restoreChecksum: { type: String, maxlength: 256 },
  warmingAt: Date,
  readyAt: Date,
  claimedAt: Date,
  activeAt: Date,
  idleSince: Date,
  lastHealthAt: Date,
  threadCount: { type: Number, min: 0 },
  lastActivityAt: Date,
  drainStartedAt: Date,
  terminatedAt: Date,
  capacityReservationActive: { type: Boolean, required: true, default: true },
  retryCount: { type: Number, required: true, min: 0, default: 0 },
  lastErrorCode: { type: String, maxlength: 80 },
  lastErrorMessage: { type: String, maxlength: 512 },
  terminationReason: { type: String, maxlength: 160 }
}, { timestamps: true, versionKey: false });

RunnerInstanceSchema.index({ environment: 1, runnerId: 1 }, { unique: true, name: 'runner_environment_id_unique' });
RunnerInstanceSchema.index(
  { environment: 1, runnerType: 1, state: 1, imageDigest: 1, templateVersion: 1, templateDigest: 1, readyAt: 1 },
  { name: 'runner_claim_lookup' }
);
RunnerInstanceSchema.index(
  { environment: 1, projectId: 1 },
  {
    unique: true,
    name: 'runner_one_live_per_project',
    partialFilterExpression: {
      projectId: { $exists: true },
      state: { $in: ['CLAIMING', 'RESTORING', 'ACTIVE', 'IDLE', 'DRAINING'] }
    }
  }
);
RunnerInstanceSchema.index({ environment: 1, leaseExpiresAt: 1 }, { name: 'runner_lease_expiry' });
RunnerInstanceSchema.index(
  { terminatedAt: 1 },
  { expireAfterSeconds: 7 * 24 * 60 * 60, name: 'runner_terminated_ttl', partialFilterExpression: { state: 'TERMINATED' } }
);

const RunnerInstance = mongoose.models.RunnerInstance || mongoose.model<IRunnerInstance>('RunnerInstance', RunnerInstanceSchema);
export default RunnerInstance;
