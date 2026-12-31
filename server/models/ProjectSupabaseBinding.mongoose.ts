import mongoose, { Schema } from 'mongoose';

const schema = new Schema({
  projectId: { type: Schema.Types.ObjectId, required: true, unique: true },
  aiProjectId: { type: Schema.Types.ObjectId, required: true, index: true },
  workspaceId: { type: Schema.Types.ObjectId, required: true, index: true },
  connectionId: { type: Schema.Types.ObjectId },
  projectRef: { type: String, required: true },
  projectName: { type: String, required: true },
  organizationName: { type: String, required: true },
  projectUrl: { type: String, required: true },
  publishableKey: { type: String, required: true, select: false },
  connectedBy: { type: String, required: true },
  local: { type: Boolean, default: false },
  functionClientEnabled: { type: Boolean, default: false },
}, { timestamps: true });

export const ProjectSupabaseBinding = mongoose.models.ProjectSupabaseBinding || mongoose.model('ProjectSupabaseBinding', schema);
