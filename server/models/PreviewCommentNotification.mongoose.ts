import mongoose, { Schema } from 'mongoose';

const schema = new Schema({
  recipientId: { type: String, required: true },
  projectId: { type: Schema.Types.ObjectId, required: true },
  threadId: { type: String, required: true },
  messageId: { type: String, required: true },
  kind: { type: String, enum: ['comment', 'reply', 'mention'], required: true },
  createdAt: { type: Date, required: true, default: Date.now },
  readAt: Date,
}, { versionKey: false });

schema.index({ recipientId: 1, projectId: 1, threadId: 1, messageId: 1 }, { unique: true });
schema.index({ recipientId: 1, createdAt: -1 });
schema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });
export default mongoose.model('PreviewCommentNotification', schema);
