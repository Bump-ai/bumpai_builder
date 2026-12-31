import mongoose, { Schema, Document } from 'mongoose';
import type { AgentPermissions } from '../../src/lib/builder/agent-permissions.js';

export interface IWorkspaceMember extends Document {
  workspaceId: mongoose.Types.ObjectId;
  userId: string;
  role: 'owner' | 'admin' | 'editor' | 'viewer';
  referralCode?: string;
  creditLimit?: number;
  creditsConsumed: number;
  reservedCredits: number;
  joinedAt: Date;
  agentPermissions?: Partial<AgentPermissions>;
}

const WorkspaceMemberSchema: Schema = new Schema({
  workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
  userId: { type: String, required: true, index: true },
  role: { 
    type: String, 
    enum: ['owner', 'admin', 'editor', 'viewer'], 
    default: 'editor' 
  },
  referralCode: { type: String, unique: true, sparse: true, select: false },
  creditLimit: { type: Number },
  creditsConsumed: { type: Number, default: 0 },
  reservedCredits: { type: Number, default: 0 },
  agentPermissions: { type: Schema.Types.Mixed, select: false },
  joinedAt: { type: Date, default: Date.now }
}, {
  timestamps: { createdAt: 'joinedAt', updatedAt: false }
});

// A user can only be in a specific workspace once
WorkspaceMemberSchema.index({ workspaceId: 1, userId: 1 }, { unique: true });

const WorkspaceMember = mongoose.models.WorkspaceMember || mongoose.model<IWorkspaceMember>('WorkspaceMember', WorkspaceMemberSchema);
export default WorkspaceMember;
