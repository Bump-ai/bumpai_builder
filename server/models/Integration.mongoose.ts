import mongoose, { Schema, Document, Model } from 'mongoose';

const APIKeySchema = new Schema(
  {
    keyName: {
      type: String,
      required: true,
    },
    instructions: {
      type: String,
    },
  },
  { _id: false }
);

export interface IIntegration extends Document {
  user?: mongoose.Types.ObjectId;
  name: string;
  description: string;
  logo?: string;
  isPublic: boolean;
  isFeatured: boolean;
  isActive: boolean;
  enableBackendFunctions: boolean;
  prompt: string;
  apiKeys: { keyName: string; instructions?: string }[];
}

const IntegrationSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'Profile',
      default: null,
    },
    name: {
      type: String,
      required: true,
      unique: true,
    },
    description: {
      type: String,
      required: true,
    },
    logo: {
      type: String,
    },
    isPublic: {
      type: Boolean,
      default: false,
    },
    isFeatured: {
      type: Boolean,
      default: false,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    enableBackendFunctions: {
      type: Boolean,
      default: false,
    },
    prompt: {
      type: String,
      required: true,
    },
    apiKeys: [APIKeySchema],
  },
  {
    timestamps: true,
  }
);

export const Integration: Model<IIntegration> =
  mongoose.models.Integration || mongoose.model<IIntegration>('Integration', IntegrationSchema);
