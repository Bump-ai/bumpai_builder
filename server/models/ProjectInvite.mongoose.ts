import mongoose, { Schema, Document } from 'mongoose';

export interface IProjectInvite extends Document {
  projectId: mongoose.Types.ObjectId;
  email: string;
  role: 'editor' | 'viewer';
  token: string;
  inviterId: string;
  expiresAt: Date;
  status: 'pending' | 'accepted' | 'expired';
  createdAt: Date;
}

const ProjectInviteSchema: Schema = new Schema({
  projectId: { type: Schema.Types.ObjectId, ref: 'ProjectMetadata', required: true, index: true },
  email: { type: String, required: true, lowercase: true, trim: true, index: true },
  role: { type: String, enum: ['editor', 'viewer'], required: true },
  token: { type: String, required: true, unique: true },
  inviterId: { type: String, required: true },
  expiresAt: { type: Date, required: true },
  status: { type: String, enum: ['pending', 'accepted', 'expired'], default: 'pending' }
}, {
  timestamps: true
});

ProjectInviteSchema.index({ projectId: 1, email: 1, status: 1 });

const ProjectInvite = mongoose.models.ProjectInvite || mongoose.model<IProjectInvite>('ProjectInvite', ProjectInviteSchema);
export default ProjectInvite;
