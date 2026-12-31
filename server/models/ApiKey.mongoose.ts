import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IApiKey extends Document {
  userId: string;
  encryptedKey: string;
  provider: 'gemini' | 'openai' | 'opencode' | 'ollama' | 'deepseek';
  label: string;
  isDefault: boolean;
  serverSalt: string;
  createdAt: Date;
}

const ApiKeySchema = new Schema(
  {
    userId: {
      type: String,
      required: true,
      index: true,
    },
    encryptedKey: {
      type: String,
      required: true,
    },
    provider: {
      type: String,
      enum: ['gemini', 'openai', 'opencode', 'ollama', 'deepseek'],
      required: true,
    },
    label: {
      type: String,
      required: true,
      default: 'My Key',
    },
    isDefault: {
      type: Boolean,
      default: false,
    },
    serverSalt: {
      type: String,
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

ApiKeySchema.index({ userId: 1, provider: 1 });

export const ApiKey: Model<IApiKey> =
  mongoose.models.ApiKey || mongoose.model<IApiKey>('ApiKey', ApiKeySchema);
