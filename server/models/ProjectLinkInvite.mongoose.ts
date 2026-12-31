import mongoose, { Schema, Document } from 'mongoose';

export interface IProjectLinkInvite extends Document {
  projectId: mongoose.Types.ObjectId;
  role: 'editor' | 'viewer';
  token: string;
  inviterId: string;
  expiresAt: Date;
  createdAt: Date;
}

const ProjectLinkInviteSchema: Schema = new Schema({
  projectId: { type: Schema.Types.ObjectId, ref: 'ProjectMetadata', required: true, index: true },
  role: { type: String, enum: ['editor', 'viewer'], required: true },
  token: { type: String, required: true, unique: true },
  inviterId: { type: String, required: true },
  expiresAt: { type: Date, required: true }
}, {
  timestamps: true
});

const ProjectLinkInvite = mongoose.models.ProjectLinkInvite || mongoose.model<IProjectLinkInvite>('ProjectLinkInvite', ProjectLinkInviteSchema);
export default ProjectLinkInvite;
