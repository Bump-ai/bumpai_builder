import mongoose, { Schema } from 'mongoose';

const schema = new Schema({
  recipientId: { type: String, required: true },
  workspaceName: { type: String, required: true },
  kind: { type: String, enum: ['referral_subscribed', 'referral_renewed'], required: true },
  credits: { type: Number, required: true },
  createdAt: { type: Date, required: true, default: Date.now },
  readAt: Date,
}, { versionKey: false });

schema.index({ recipientId: 1, createdAt: -1 });
schema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

export default mongoose.model('ReferralRewardNotification', schema);
