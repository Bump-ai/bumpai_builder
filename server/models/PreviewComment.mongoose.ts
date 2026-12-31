import mongoose, { Schema } from 'mongoose';

const reaction = new Schema({ emoji: { type: String, required: true }, authorId: { type: String, required: true } }, { _id: false });

const message = {
  id: { type: String, required: true },
  authorId: { type: String, required: true },
  text: { type: String, required: true },
  createdAt: { type: Date, required: true, default: Date.now },
  editedAt: Date,
  deleted: { type: Boolean, default: false },
  reactions: { type: [reaction], default: [] },
};
const reply = new Schema(message, { _id: false });
const comment = new Schema({
  ...message,
  projectId: { type: Schema.Types.ObjectId, required: true },
  shareTokenId: String,
  route: { type: String, required: true },
  anchor: { type: Schema.Types.Mixed, required: true },
  image: { type: String, select: false },
  resolved: { type: Boolean, default: false },
  replies: { type: [reply], default: [] },
}, { versionKey: false, timestamps: { createdAt: false, updatedAt: true } });

comment.index({ projectId: 1, id: 1 }, { unique: true });
comment.index({ projectId: 1, createdAt: -1 });
comment.index({ projectId: 1, shareTokenId: 1, createdAt: -1 });

export default mongoose.model('PreviewComment', comment);

