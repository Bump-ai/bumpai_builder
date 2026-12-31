import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  _id: { type: String, required: true },
  projectId: { type: String, required: true },
  preview: { type: Buffer, required: true },
  source: Buffer,
  expiresAt: { type: Date, required: true, index: { expires: 0 } },
}, { versionKey: false });

type Inspection = mongoose.InferSchemaType<typeof schema>;
const model: mongoose.Model<Inspection> = mongoose.models.PreviewInspection ?? mongoose.model<Inspection>('PreviewInspection', schema);
export default model;
