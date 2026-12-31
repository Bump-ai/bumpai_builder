import mongoose, { Schema, Document } from 'mongoose';

export interface IWorkspaceInvite extends Document {
  workspaceId: mongoose.Types.ObjectId;
  email: string;
  role: 'admin' | 'editor' | 'viewer';
  token: string;
  inviterId: string; // Auth0 sub of the person who sent the invite
  expiresAt: Date;
  status: 'pending' | 'accepted' | 'expired';
}

const WorkspaceInviteSchema: Schema = new Schema({
  workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
  email: { type: String, required: true, lowercase: true, trim: true, index: true },
  role: { 
    type: String, 
    enum: ['admin', 'editor', 'viewer'], 
    required: true 
  },
  token: { type: String, required: true, unique: true },
  inviterId: { type: String, required: true },
  expiresAt: { type: Date, required: true },
  status: { 
    type: String, 
    enum: ['pending', 'accepted', 'expired'], 
    default: 'pending' 
  }
}, {
  timestamps: true
});

// A specific email can only have one pending invite per workspace
WorkspaceInviteSchema.index({ workspaceId: 1, email: 1, status: 1 });

const WorkspaceInvite = mongoose.models.WorkspaceInvite || mongoose.model<IWorkspaceInvite>('WorkspaceInvite', WorkspaceInviteSchema);
export default WorkspaceInvite;