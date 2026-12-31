import mongoose, { Schema, Document } from 'mongoose';

export interface IWorkspaceLinkInvite extends Document {
  workspaceId: mongoose.Types.ObjectId;
  role: 'editor' | 'viewer';
  token: string;
  inviterId: string;
  expiresAt: Date;
  createdAt: Date;
}

const WorkspaceLinkInviteSchema: Schema = new Schema({
  workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
  role: { type: String, enum: ['editor', 'viewer'], required: true },
  token: { type: String, required: true, unique: true },
  inviterId: { type: String, required: true },
  expiresAt: { type: Date, required: true }
}, {
  timestamps: true
});

const WorkspaceLinkInvite = mongoose.models.WorkspaceLinkInvite || mongoose.model<IWorkspaceLinkInvite>('WorkspaceLinkInvite', WorkspaceLinkInviteSchema);
export default WorkspaceLinkInvite;