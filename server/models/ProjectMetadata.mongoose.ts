import mongoose, { Schema, Document } from 'mongoose';
import type { AppImagePlan } from '../services/AppImagePlan.js';

export interface ICheckpointMeta {
  id: string;
  timestamp: Date;
  title?: string;
  storageUserId?: string;
  legacyStorageUserId?: string;
  directCodeBatchId?: string;
}

export interface DirectCodeChange {
  path: string;
  before: string;
  after: string;
}

export interface DirectCodeBatch {
  id: string;
  sessionId: string;
  startedAt: Date;
  beforeCheckpointId: string;
  checkpointId?: string;
  changes: DirectCodeChange[];
  pending?: DirectCodeChange;
}

export interface ISharedUser {
  userId: string;
  role: 'editor' | 'viewer';
  addedAt: Date;
  creditLimit?: number;
}

export interface IPlanningQuestionOption {
  id: string;
  label: string;
  description?: string;
}

export interface IPlanningQuestion {
  id: string;
  question: string;
  options: IPlanningQuestionOption[];
  allowCustom?: boolean;
}

export interface IProjectMetadata extends Document {
  workspaceId?: mongoose.Types.ObjectId;
  folderId?: mongoose.Types.ObjectId;
  userId: string;
  creatorId: string;
  name: string;
  description?: string;
  brandColor?: string;
  templateId?: mongoose.Types.ObjectId;
  aiProjectId: mongoose.Types.ObjectId;
  projectPath: string;
  thumbnail?: string;
  tags?: string[];
  isPublic: boolean;
  createdAt: Date;
  updatedAt: Date;
  lastAccessedAt?: Date;
  status: 'active' | 'archived' | 'deleted' | 'creating' | 'restoring';
  planInitialized: boolean;
  databaseProvider?: 'bump' | 'supabase';
  hasSuccessfulBuild: boolean;
  lastToolExecuted?: string;
  hasScreenshot?: boolean;
  contextSupplied: boolean;
  /** @deprecated Legacy pool only. Runner V2 credentials live encrypted on RunnerInstance. */
  agentSecret?: string;
  mobileStatus: 'uninitialized' | 'installed';
  activeVitePodId?: string;
  activeMobilePodId?: string;
  activeRunnerId?: string;
  runnerLeaseVersion?: number;
  runnerStatus?: 'none' | 'queued' | 'allocating' | 'restoring' | 'ready' | 'active' | 'idle' | 'draining' | 'failed';
  lastRunnerActivityAt?: Date;
  runnerLastPromptAt?: Date;
  runnerLastGenerationActivityAt?: Date;
  runnerWakeAt?: Date;
  runnerActivityVersion?: number;
  lastCheckpointId?: string;
  checkpointStorageUserId?: string;
  lastCheckpointAt?: Date;
  checkpointGeneration?: string;
  checkpointChecksum?: string;
  checkpointSizeBytes?: number;
  checkpointManifestGeneration?: string;
  checkpoints?: ICheckpointMeta[];
  directCodeBatch?: DirectCodeBatch;
  checkpointRestoreOperationId?: string;
  checkpointRestoreCheckpointId?: string;
  checkpointRestoreReplayRequestId?: string;
  checkpointRestoreReplayActorId?: string;
  checkpointRestoreStatus?: 'restoring' | 'succeeded' | 'failed';
  checkpointRestoreErrorCode?: string;
  checkpointRestoreStartedAt?: Date;
  checkpointRestoreCompletedAt?: Date;
  deletedAt?: Date;
  publishedUrl?: string;
  lastPublishedAt?: Date;
  internalPreviewStorageUserId?: string;
  internalPreviewPath?: string;
  internalPreviewPreviousPath?: string;
  internalPreviewRevision?: string;
  draftCheckpointRevision?: string;
  draftSyncAt?: Date;
  draftSyncLeaseToken?: string;
  draftSyncLeaseUntil?: Date;
  previewSyncLeaseToken?: string;
  previewSyncLeaseUntil?: Date;
  draftBuildError?: string;
  draftBuildErrorRevision?: string;
  publishedEnvironment?: 'dev' | 'prod';
  publishedSubdomain?: string;
  customDomain?: string;
  customDomainStatus?: 'pending' | 'active' | 'failed' | 'none';
  customDomainEnvironment?: 'dev' | 'prod';
  cloudflareZoneId?: string;
  cloudflareHostnameId?: string;
  customDomainCnameTarget?: string;
  customDomainVerification?: Array<{
    type: string;
    name: string;
    value: string;
  }>;
  screenshotUrl?: string;
  publishVisibility?: 'public' | 'workspace' | 'selected';
  publishAllowedMembers?: string[];
  visitorAnalyticsEnabled?: boolean;
  sharedWith?: ISharedUser[];
  visibility?: 'workspace' | 'invited';
  planningStatus?: 'idle' | 'questions' | 'generating' | 'plan' | 'approved' | 'building';
  planningPrompt?: string;
  planningConnectorIds?: import('../../src/lib/builder/connectors.js').ProjectConnectorId[];
  planningQuestions?: IPlanningQuestion[];
  planningAnswers?: Record<string, string>;
  planningPlan?: string;
  planningRevision?: number;
  planningImagePlan?: AppImagePlan;
  initialBuildImages?: { completedAt: Date; reason: string; generated: Array<{ assetKey: string; title: string; purpose: string; publicUrl: string; publicPath: string; altText?: string }> };
  planningBasePlan?: string;
  planningModel?: string;
  lastGenerationModel?: string;
  lastGenerationProviderMode?: 'platform' | 'byok';
  lastGenerationAt?: Date;
}

const ProjectMetadataSchema: Schema = new Schema({
  workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
  folderId: { type: Schema.Types.ObjectId, ref: 'Folder', index: true },
  userId: { type: String, required: true, index: true },
  creatorId: { type: String, required: true, index: true },
  name: { type: String, required: true },
  description: { type: String },
  // Captured from the built app's own CSS during runtime verification.
  brandColor: { type: String },
  templateId: { type: Schema.Types.ObjectId, ref: 'AppTemplate' },
  aiProjectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true },
  planInitialized: { type: Boolean, default: false },
  databaseProvider: { type: String, enum: ['bump', 'supabase'] },
  hasSuccessfulBuild: { type: Boolean, default: false },
  contextSupplied: { type: Boolean, default: false },
  lastToolExecuted: { type: String },
  hasScreenshot: { type: Boolean, default: false },
  projectPath: { type: String, required: true, unique: true },
  screenshotUrl: { type: String },
  thumbnail: { type: String },
  tags: [{ type: String }],
  isPublic: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
  lastAccessedAt: { type: Date },
  deletedAt: { type: Date },
  status: {
    type: String,
    enum: ['active', 'archived', 'deleted', 'creating', 'restoring'],
    default: 'active'
  },
  agentSecret: { 
    type: String, 
    required: false,
    select: false 
  },
  mobileStatus: {
    type: String,
    enum: ['uninitialized', 'installed'],
    default: 'uninitialized'
  },
  activeVitePodId: { type: String },
  activeMobilePodId: { type: String },
  activeRunnerId: { type: String, index: true },
  runnerLeaseVersion: { type: Number, min: 1 },
  runnerStatus: {
    type: String,
    enum: ['none', 'queued', 'allocating', 'restoring', 'ready', 'active', 'idle', 'draining', 'failed'],
    default: 'none',
    index: true
  },
  lastRunnerActivityAt: { type: Date },
  runnerLastPromptAt: { type: Date },
  runnerLastGenerationActivityAt: { type: Date },
  runnerWakeAt: { type: Date },
  runnerActivityVersion: { type: Number, default: 0 },
  lastCheckpointId: { type: String },
  checkpointStorageUserId: { type: String },
  lastCheckpointAt: { type: Date },
  checkpointGeneration: { type: String },
  checkpointChecksum: { type: String },
  checkpointSizeBytes: { type: Number, min: 1 },
  checkpointManifestGeneration: { type: String },
  directCodeBatch: { type: new Schema({
    id: { type: String, required: true },
    sessionId: { type: String, required: true },
    startedAt: { type: Date, required: true },
    beforeCheckpointId: { type: String, required: true },
    checkpointId: String,
    changes: { type: [new Schema({ path: String, before: String, after: String }, { _id: false })], default: [] },
    pending: { type: new Schema({ path: String, before: String, after: String }, { _id: false }) },
  }, { _id: false }) },
  checkpoints: [{
    id: String,
    timestamp: Date,
    title: { type: String, maxlength: 76 },
    storageUserId: String,
    legacyStorageUserId: String,
    directCodeBatchId: String,
  }],
  checkpointRestoreOperationId: { type: String, maxlength: 80 },
  checkpointRestoreCheckpointId: { type: String, maxlength: 80 },
  checkpointRestoreReplayRequestId: { type: String, maxlength: 128 },
  checkpointRestoreReplayActorId: String,
  checkpointRestoreStatus: { type: String, enum: ['restoring', 'succeeded', 'failed'] },
  checkpointRestoreErrorCode: { type: String, maxlength: 80 },
  checkpointRestoreStartedAt: { type: Date },
  checkpointRestoreCompletedAt: { type: Date },
  publishedUrl: { type: String },
  lastPublishedAt: { type: Date },
  internalPreviewStorageUserId: { type: String },
  internalPreviewPath: { type: String },
  internalPreviewPreviousPath: { type: String },
  internalPreviewRevision: { type: String },
  draftCheckpointRevision: { type: String },
  draftSyncAt: { type: Date, index: true },
  draftSyncLeaseToken: { type: String },
  draftSyncLeaseUntil: { type: Date },
  previewSyncLeaseToken: { type: String },
  previewSyncLeaseUntil: { type: Date },
  draftBuildError: { type: String, maxlength: 4000 },
  draftBuildErrorRevision: { type: String },
  publishedEnvironment: { type: String, enum: ['dev', 'prod'], index: true },
  publishedSubdomain: { type: String, index: true },

  // ✅ CUSTOM DOMAIN SUPPORT
  customDomain: { type: String, unique: true, sparse: true },
  customDomainStatus: { 
    type: String, 
    enum: ['pending', 'active', 'failed', 'none'], 
    default: 'none' 
  },
  customDomainEnvironment: { type: String, enum: ['dev', 'prod'], index: true },
  cloudflareZoneId: { type: String },
  cloudflareHostnameId: { type: String },
  customDomainCnameTarget: { type: String },
  customDomainVerification: [{
    type: { type: String },
    name: { type: String },
    value: { type: String }
  }],

  publishVisibility: {
    type: String,
    enum: ['public', 'workspace', 'selected'],
    default: 'public'
  },
  publishAllowedMembers: [{ type: String }],
  visitorAnalyticsEnabled: { type: Boolean, default: true },

  sharedWith: [{
    userId: { type: String, required: true },
    role: { type: String, enum: ['editor', 'viewer'], required: true },
    addedAt: { type: Date, default: Date.now },
    creditLimit: { type: Number }
  }],

  visibility: {
    type: String,
    enum: ['workspace', 'invited'],
    default: 'workspace',
    index: true
  },
  planningStatus: {
    type: String,
    enum: ['idle', 'questions', 'generating', 'plan', 'approved', 'building'],
    default: 'idle',
    index: true
  },
  planningPrompt: { type: String },
  planningConnectorIds: { type: [String], default: undefined },
  planningQuestions: [{
    id: String,
    question: String,
    options: [{ id: String, label: String, description: String, _id: false }],
    allowCustom: Boolean,
    _id: false
  }],
  planningAnswers: { type: Schema.Types.Mixed, default: {} },
  planningPlan: { type: String },
  planningRevision: { type: Number, default: 0 },
  planningImagePlan: { type: Schema.Types.Mixed },
  initialBuildImages: { type: Schema.Types.Mixed },
  planningBasePlan: { type: String },
  planningModel: { type: String },
  lastGenerationModel: { type: String },
  lastGenerationProviderMode: { type: String, enum: ['platform', 'byok'] },
  lastGenerationAt: { type: Date }
}, {
  timestamps: true
});

// Indexes
ProjectMetadataSchema.index({ userId: 1, status: 1 });
ProjectMetadataSchema.index({ createdAt: -1 });

const ProjectMetadata = mongoose.models.ProjectMetadata || mongoose.model<IProjectMetadata>('ProjectMetadata', ProjectMetadataSchema);
export default ProjectMetadata;
