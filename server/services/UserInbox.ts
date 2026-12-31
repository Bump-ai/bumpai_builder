import type { Request, Response } from 'express';
import { isObjectIdOrHexString } from 'mongoose';
import PreviewCommentNotification from '../models/PreviewCommentNotification.mongoose.js';
import ReferralRewardNotification from '../models/ReferralRewardNotification.mongoose.js';
import { previewCommentNotifications } from './PreviewCommentInbox.js';

export async function listUserInbox(req: Request, res: Response) {
  res.set('Cache-Control', 'private, no-store');
  const [comments, rewards] = await Promise.all([
    previewCommentNotifications(req.userId!),
    ReferralRewardNotification.find({ recipientId: req.userId }).sort({ createdAt: -1 }).limit(100).lean(),
  ]);
  const notifications = [
    ...comments,
    ...rewards.map(entry => ({
      id: String(entry._id), kind: entry.kind, credits: entry.credits, workspaceName: entry.workspaceName,
      createdAt: entry.createdAt, readAt: entry.readAt,
    })),
  ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 100);
  res.json({ notifications });
}

export async function readUserInbox(req: Request, res: Response) {
  const { id } = req.params;
  if (id !== 'all' && !isObjectIdOrHexString(id)) {
    return res.status(404).json({ error: 'Notification not found.' });
  }
  const filter = { recipientId: req.userId, readAt: { $exists: false }, ...(id === 'all' ? {} : { _id: id }) };
  const update = { $set: { readAt: new Date() } };
  await Promise.all([
    PreviewCommentNotification.updateMany(filter, update),
    ReferralRewardNotification.updateMany(filter, update),
  ]);
  res.json({ success: true });
}
