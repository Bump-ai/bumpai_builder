import mongoose, { Schema, Document } from 'mongoose';

export interface IPodPool extends Document {
  uuid: string;
  type: 'vite' | 'mobile';
  status: 'available' | 'claimed';
  claimedByProjectId: mongoose.Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const PodPoolSchema: Schema = new Schema({
  uuid: { type: String, required: true, unique: true, index: true },
  type: { type: String, enum: ['vite', 'mobile'], required: true, index: true },
  status: { type: String, enum: ['available', 'claimed'], default: 'available', index: true },
  claimedByProjectId: { type: Schema.Types.ObjectId, ref: 'Project', default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
}, {
  timestamps: true
});

// Compound index for fast querying of available pods
PodPoolSchema.index({ type: 1, status: 1 });

const PodPool = mongoose.models.PodPool || mongoose.model<IPodPool>('PodPool', PodPoolSchema);
export default PodPool;
