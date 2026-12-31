import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IAppTemplate extends Document {
  name: string;
  iconName: string;
  iconColor: string;
  prompt: string;
  isActive: boolean;
}

const AppTemplateSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
    },
    iconName: {
      type: String,
      required: true,
    },
    iconColor: {
      type: String,
      required: true,
    },
    prompt: {
      type: String,
      required: true,
      maxlength: 1000,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

export const AppTemplate: Model<IAppTemplate> =
  (mongoose.models.AppTemplate as Model<IAppTemplate>) ||
  mongoose.model<IAppTemplate>('AppTemplate', AppTemplateSchema);
