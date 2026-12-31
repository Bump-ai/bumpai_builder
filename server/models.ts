// File: server/models.ts
import mongoose, { Schema, Document } from 'mongoose';
import type { TimelineDetail } from '../src/lib/builder/run-timeline.js';

export interface ChatMessage {
  role: 'human' | 'assistant' | 'system' | 'status' | 'build' | 'subtask';
  content: string;
  timestamp: Date;
  stepId?: string;
  requestId?: string;
  authorId?: string;
  connectorIds?: import('../src/lib/builder/connectors.js').ProjectConnectorId[];
  replayOfRequestId?: string;
  status?: 'in-progress' | 'completed' | 'failed';
  isToolCall?: boolean;
  timelineDetail?: TimelineDetail;
  // ✅ ADD THIS: Support for file attachments in history
  files?: Array<{
    name: string;
    url: string; // The public URL (e.g. /uploads/...)
    mimeType: string;
    filename?: string;
    path?: string;
  }>;
  edits?: Array<{
    path: string;
    action: string;
    timestamp?: Date;
  }>;
}

export interface ISession extends Document {
  chatHistory: ChatMessage[];
  project: mongoose.Schema.Types.ObjectId; // Link to IProject
  projectMetadataId: mongoose.Schema.Types.ObjectId; // NEW: Link to IProjectMetadata
  lastUpdated: Date;
}

export interface IProject extends Document {
  aiMemory: string;
  sessions: mongoose.Schema.Types.ObjectId[];
  projectMetadataId: mongoose.Schema.Types.ObjectId; // NEW: Link to IProjectMetadata
  createdAt: Date;
  updatedAt: Date;
}

export interface IBuildState extends Document {
  status: 'success' | 'failure' | 'in-progress';
  timestamp: Date;
  errorMessage?: string;
  buildType: 'web' |
 'android' | 'ios';
}

const ChatMessageSchema = new Schema({
  role: {
    type: String,
    enum: ['human', 'assistant', 'system', 'status', 'build', 'subtask'],
    required: true
  },
  content: {
    type: String,
    required: true,
    trim: true,
    minlength: 1
  },
  timestamp: {
    type: Date,
    default: Date.now
  },
  stepId: {
    type: String,
    sparse: true
  },
  requestId: {
    type: String,
    sparse: true
  },
  authorId: String,
  connectorIds: { type: [String], default: undefined },
  replayOfRequestId: String,
  timelineDetail: { type: new Schema({
    kind: { type: String, enum: ['command', 'sql', 'note', 'connector', 'stripe', 'shopify', 'preview-inspection'] }, text: String,
    fields: { type: [new Schema({ label: String, value: String, groups: Schema.Types.Mixed }, { _id: false })], default: undefined },
    count: Number, presentation: String,
    inspectionId: String, hasSource: Boolean,
    connector: String, connectionId: String, connectionName: String, method: String, path: String,
    body: Schema.Types.Mixed, outcome: String,
    state: { type: String, enum: ['pending', 'reconnect', 'succeeded', 'failed'] },
    headers: { type: new Schema({ Accept: String, 'Content-Type': String }, { _id: false }), default: undefined },
  }, { _id: false }) },
  status: {
    type: String,
    enum: ['in-progress', 'completed', 'failed'],
    sparse: true
  },
  isToolCall: {
    type: Boolean,
    default: false
  },
  // ✅ ADD THIS: Schema definition for files
  files: [{
    name: String,
    url: String,
    mimeType: String,
    filename: String,
    path: String,
    _id: false // No need for specific IDs for sub-docs here usually
  }],
  edits: [{
    path: String,
    action: String,
    timestamp: Date,
    _id: false
  }]
}, { _id: false });

const SessionSchema: Schema = new Schema({
  chatHistory: {
    type: [ChatMessageSchema],
    default: []
  },
  project: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Project',
    required: true
  },
  // NEW: Link to ProjectMetadata
  projectMetadataId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'ProjectMetadata',
    required: true,
    index: true
  },
  lastUpdated: {
    type: Date,
    default: Date.now
  }
}, {
  timestamps: true,
  versionKey: false
});

const ProjectSchema: Schema = new Schema({
  aiMemory: {
    type: String,
    default: ''
  },
  sessions: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Session'
  }],
  // NEW: Link to ProjectMetadata
  projectMetadataId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'ProjectMetadata',
    required: true,
    index: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
}, {
  timestamps: true,
  versionKey: false
});

const BuildStateSchema: Schema = new Schema({
  status: {
    type: String,
    enum: ['success', 'failure', 'in-progress'],
    required: true
  },
  timestamp: {
    type: Date,
    default: Date.now
  },
  errorMessage: {
    type: String,
    sparse: true
  },
  buildType: {
    type: String,
    enum: ['web', 'android', 'ios'],
    required: true
  }
}, {
  timestamps: true,
  versionKey: false
});

SessionSchema.index({ lastUpdated: -1 });
SessionSchema.index({ 'chatHistory.timestamp': -1 });
ProjectSchema.index({ updatedAt: -1 });
BuildStateSchema.index({ timestamp: -1 });
BuildStateSchema.index({ buildType: 1, timestamp: -1 });

export const Session = mongoose.models.Session || mongoose.model<ISession>('Session', SessionSchema);
export const Project = mongoose.models.Project || mongoose.model<IProject>('Project', ProjectSchema);
export const BuildState = mongoose.models.BuildState || mongoose.model<IBuildState>('BuildState', BuildStateSchema);
