import mongoose, { Schema, Document } from 'mongoose';

export interface IFolder extends Document {
  workspaceId: mongoose.Types.ObjectId;
  name: string;
  visibility: 'workspace' | 'personal';
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const FolderSchema: Schema = new Schema({
  workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
  name: { type: String, required: true },
  visibility: { type: String, enum: ['workspace', 'personal'], default: 'workspace' },
  createdBy: { type: String, required: true, index: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
}, {
  timestamps: true
});

const Folder = mongoose.models.Folder || mongoose.model<IFolder>('Folder', FolderSchema);
export default Folder;