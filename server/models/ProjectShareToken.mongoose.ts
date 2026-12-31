import mongoose, { Schema, Document } from 'mongoose';

export interface IProjectShareToken extends Document {
  projectId: mongoose.Types.ObjectId;
  role: 'viewer';
  tokenId: string;
  inviterId: string;
  name?: string;
  allowComments?: boolean;
  expiresAt: Date;
  status: 'active' | 'revoked' | 'expired';
  createdAt: Date;
}

const ProjectShareTokenSchema: Schema = new Schema({
  projectId: { type: Schema.Types.ObjectId, ref: 'ProjectMetadata', required: true, index: true },
  role: { type: String, enum: ['viewer'], default: 'viewer' },
  tokenId: { type: String, required: true, unique: true },
  inviterId: { type: String, required: true },
  name: { type: String, maxlength: 80 },
  allowComments: { type: Boolean, default: false },
  expiresAt: { type: Date, required: true },
  status: { type: String, enum: ['active', 'revoked', 'expired'], default: 'active' }
}, {
  timestamps: true
});

const ProjectShareToken = mongoose.models.ProjectShareToken || mongoose.model<IProjectShareToken>('ProjectShareToken', ProjectShareTokenSchema);
export default ProjectShareToken;
