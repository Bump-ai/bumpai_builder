import type { Request, Response } from 'express';
import { isValidObjectId } from 'mongoose';
import PreviewCommentNotification from '../models/PreviewCommentNotification.mongoose.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { checkProjectAccess } from '../utils/workspaceUtils.js';

export async function notifyPreviewComment(req: Request, thread: {
  id: string; authorId: string; replies?: Array<{ id: string; authorId: string }>;
}, messageId: string, kind: 'comment' | 'reply') {
  const project = req.project;
  const recipients = new Map<string, 'comment' | 'reply' | 'mention'>();
  if (kind === 'comment') recipients.set(project.userId, kind);
  else {
    recipients.set(thread.authorId, kind);
    for (const reply of thread.replies ?? []) {
      if (reply.id === messageId) break;
      recipients.set(reply.authorId, kind);
    }
  }
  if (!req.previewCommentShareId && Array.isArray(req.body?.mentions)) {
    for (const id of req.body.mentions.slice(0, 10)) {
      if (typeof id === 'string' && id.length <= 160) recipients.set(id, 'mention');
    }
  }
  if (req.userId) recipients.delete(req.userId);
  const operations = await Promise.all([...recipients].filter(([id]) => id && !id.startsWith('preview-guest:')).map(async ([recipientId, reason]) => {
    if (!(await checkProjectAccess(project, recipientId)).hasAccess) return null;
    const filter = { recipientId, projectId: project._id, threadId: thread.id, messageId };
    return { updateOne: { filter, update: { $setOnInsert: { ...filter, kind: reason, createdAt: new Date() } }, upsert: true } };
  }));
  const allowed = operations.filter(operation => operation !== null);
  if (allowed.length) await PreviewCommentNotification.bulkWrite(allowed, { ordered: false });
}

export async function previewCommentNotifications(userId: string) {
  const entries = await PreviewCommentNotification.find({ recipientId: userId }).sort({ createdAt: -1 }).limit(100).lean();
  const projectIds = [...new Set(entries.map(entry => String(entry.projectId)))];
  const projects = await ProjectMetadata.find({ _id: { $in: projectIds }, status: { $ne: 'deleted' } }).lean();
  const allowed = new Map<string, string>();
  await Promise.all(projects.map(async project => {
    if ((await checkProjectAccess(project, userId)).hasAccess) allowed.set(String(project._id), project.name);
  }));
  return entries.flatMap(entry => {
    const projectId = String(entry.projectId);
    if (!allowed.has(projectId)) return [];
    return [{
      id: String(entry._id), projectId, projectName: allowed.get(projectId), threadId: entry.threadId,
      kind: entry.kind, createdAt: entry.createdAt, readAt: entry.readAt,
    }];
  });
}

export async function listPreviewCommentInbox(req: Request, res: Response) {
  res.set('Cache-Control', 'private, no-store');
  res.json({ notifications: await previewCommentNotifications(req.userId!) });
}

export async function readPreviewCommentInbox(req: Request, res: Response) {
  if (req.params.id !== 'all' && !isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Notification not found.' });
  await PreviewCommentNotification.updateMany({
    recipientId: req.userId, readAt: { $exists: false },
    ...(req.params.id === 'all' ? {} : { _id: req.params.id }),
  }, { $set: { readAt: new Date() } });
  return res.json({ success: true });
}
