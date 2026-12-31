import mongoose, { Document, Model, Schema } from 'mongoose';
import type { ModelProvider } from '../config/llm_models.js';

export interface ICredential extends Document {
  userId: string;
  provider: ModelProvider;
  label: string;
  maskedKey: string;
  isDefault: boolean;
  schemaVersion: 2;
  ciphertext: string;
  iv: string;
  authTag: string;
  wrappedDek: string;
  kmsKeyName: string;
  migratedFromLegacyId?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
  lastUsedAt?: Date;
}

const CredentialSchema = new Schema<ICredential>(
  {
    userId: { type: String, required: true, index: true },
    provider: {
      type: String,
      enum: ['gemini', 'openai', 'opencode', 'ollama', 'deepseek'],
      required: true,
      index: true,
    },
    label: { type: String, required: true, maxlength: 80 },
    maskedKey: { type: String, required: true, maxlength: 32 },
    isDefault: { type: Boolean, default: false },
    schemaVersion: { type: Number, required: true, immutable: true, default: 2 },
    ciphertext: { type: String, required: true, select: false },
    iv: { type: String, required: true, select: false },
    authTag: { type: String, required: true, select: false },
    wrappedDek: { type: String, required: true, select: false },
    kmsKeyName: { type: String, required: true, select: false },
    migratedFromLegacyId: { type: Schema.Types.ObjectId },
    lastUsedAt: { type: Date },
  },
  {
    collection: 'credentials',
    timestamps: true,
  },
);

CredentialSchema.index({ userId: 1, provider: 1, createdAt: -1 });
CredentialSchema.index({ migratedFromLegacyId: 1 }, { unique: true, sparse: true });
CredentialSchema.index(
  { userId: 1, provider: 1, isDefault: 1 },
  { unique: true, partialFilterExpression: { isDefault: true } },
);

export const Credential: Model<ICredential> =
  mongoose.models.Credential || mongoose.model<ICredential>('Credential', CredentialSchema);
