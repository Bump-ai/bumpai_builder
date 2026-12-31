import type { Request, Response } from 'express';
import PreviewComment from '../models/PreviewComment.mongoose.js';
import { createHash } from 'node:crypto';
import { notifyPreviewComment } from '../services/PreviewCommentInbox.js';
import { parsePreviewAnchor, previewImage, previewPageKey, previewReactions } from '../../src/lib/builder/preview-interactions.js';

const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9-]{36}$/i.test(value);
const messageText = (value: unknown) => typeof value === 'string' && value.trim().length <= 2500 ? value.trim() : '';
declare global {
  namespace Express {
    interface Request { previewCommentShareId?: string }
  }
}

const scope = (req: Request) => ({
  projectId: req.project._id,
  ...(req.previewCommentShareId ? { shareTokenId: req.previewCommentShareId } : {}),
});
const target = (req: Request) => ({ ...scope(req), id: req.params.commentId });
const canModerate = (req: Request) => ['owner', 'admin'].includes(req.userProjectRole || '');
const projection = '-_id -projectId -shareTokenId';

function present<T extends { authorId: string; reactions?: { authorId: string }[]; replies?: { authorId: string; reactions?: { authorId: string }[] }[] }>(req: Request, thread: T) {
  if (!req.previewCommentShareId) return thread;
  const guestAuthor = (id: string) => id.startsWith('preview-guest:') ? id :
    'preview-team:' + createHash('sha256').update(req.previewCommentShareId + ':' + id).digest('hex');
  const message = <M extends { authorId: string; reactions?: { authorId: string }[] }>(value: M) => ({
    ...value, authorId: guestAuthor(value.authorId),
    reactions: value.reactions?.map(reaction => ({ ...reaction, authorId: guestAuthor(reaction.authorId) })),
  });
  return { ...message(thread), replies: thread.replies?.map(message) };
}

export async function listPreviewComments(req: Request, res: Response) {
  res.set('Cache-Control', 'private, no-store');
  const comments = await PreviewComment.find(scope(req)).select(projection + ' -replies -reactions')
    .sort({ createdAt: -1 }).limit(100).lean();
  res.json({ comments: comments.map(comment => present(req, comment)) });
}

export async function getPreviewComment(req: Request, res: Response) {
  res.set('Cache-Control', 'private, no-store');
  if (!validId(req.params.commentId)) return res.status(404).json({ error: 'Comment not found.' });
  const comment = await PreviewComment.findOne(target(req)).select(projection + ' +image').lean();
  if (!comment) return res.status(404).json({ error: 'Comment not found.' });
  return res.json({ comment: present(req, comment) });
}

export async function addPreviewComment(req: Request, res: Response) {
  const { id, route, text, anchor, image } = req.body || {};
  const body = messageText(text);
  const location = parsePreviewAnchor(anchor);
  const page = typeof route === 'string' ? previewPageKey(route) : '';
  const screenshot = previewImage(image);
  if (!validId(id) || !body || !location || !page || (image && !screenshot)) {
    return res.status(400).json({ error: 'Enter a comment and choose a valid location in the preview.' });
  }
  const existing = { ...scope(req), id, authorId: req.userId };
  try {
    const comment = await PreviewComment.findOneAndUpdate(existing, { $setOnInsert: {
      ...existing, route: page, text: body, anchor: location, image: screenshot, createdAt: new Date(),
    } }, { upsert: true, returnDocument: 'after' }).select(projection + ' +image').lean();
    if (!comment) return res.status(409).json({ error: 'Could not create the comment.' });
    await notifyPreviewComment(req, comment, id, 'comment');
    return res.status(201).json({ comment: present(req, comment) });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      const comment = await PreviewComment.findOne(existing).select(projection + ' +image').lean();
      if (comment) {
        await notifyPreviewComment(req, comment, id, 'comment');
        return res.json({ comment: present(req, comment) });
      }
      return res.status(409).json({ error: 'This comment identifier is already in use.' });
    }
    throw error;
  }
}

export async function replyToPreviewComment(req: Request, res: Response) {
  const { id, text } = req.body || {};
  const body = messageText(text);
  if (!validId(req.params.commentId) || !validId(id) || !body) return res.status(400).json({ error: 'Enter a reply.' });
  const comment = await PreviewComment.findOneAndUpdate(
    { ...target(req), resolved: false, 'replies.99': { $exists: false }, 'replies.id': { $ne: id } },
    { $push: { replies: { id, text: body, authorId: req.userId, createdAt: new Date() } } },
    { returnDocument: 'after' },
  ).select(projection + ' +image').lean();
  if (comment) {
    await notifyPreviewComment(req, comment, id, 'reply');
    return res.json({ comment: present(req, comment) });
  }
  const existing = await PreviewComment.findOne({ ...target(req), replies: { $elemMatch: { id, authorId: req.userId } } })
    .select(projection + ' +image').lean();
  if (existing) {
    await notifyPreviewComment(req, existing, id, 'reply');
    return res.json({ comment: present(req, existing) });
  }
  return res.status(409).json({ error: 'This thread is resolved, full, or unavailable.' });
}

export async function resolvePreviewComment(req: Request, res: Response) {
  const resolved = req.body?.resolved;
  if (!validId(req.params.commentId) || typeof resolved !== 'boolean') return res.status(400).json({ error: 'Choose a thread and a resolution state.' });
  const filter = { ...target(req), ...(req.userProjectRole === 'viewer' ? { authorId: req.userId } : {}) };
  const comment = await PreviewComment.findOneAndUpdate(filter, { $set: { resolved } }, { returnDocument: 'after' })
    .select(projection + ' +image').lean();
  if (!comment) return res.status(404).json({ error: 'Comment not found.' });
  return res.json({ comment: present(req, comment) });
}

export async function updatePreviewCommentMessage(req: Request, res: Response) {
  const { commentId, messageId } = req.params;
  if (!validId(commentId) || !validId(messageId)) return res.status(404).json({ error: 'Comment not found.' });
  const input = req.body || {};
  const root = commentId === messageId;
  const prefix = root ? '' : 'replies.$.';
  const eligible = { id: messageId, deleted: { $ne: true },
    ...(input.type === 'react' || (input.type === 'delete' && canModerate(req)) ? {} : { authorId: req.userId }),
  };
  const filter = { ...target(req), ...(root ? eligible : { replies: { $elemMatch: eligible } }) };
  let update;
  if (input.type === 'edit' && messageText(input.text)) {
    update = { $set: { [prefix + 'text']: messageText(input.text), [prefix + 'editedAt']: new Date() } };
  } else if (input.type === 'delete') {
    update = { $set: { [prefix + 'text']: '[Deleted]', [prefix + 'deleted']: true, [prefix + 'reactions']: [] },
      ...(root ? { $unset: { image: 1 } } : {}) };
  } else if (input.type === 'react' && previewReactions.includes(input.emoji) && typeof input.active === 'boolean') {
    update = { [input.active ? '$addToSet' : '$pull']: { [prefix + 'reactions']: { emoji: input.emoji, authorId: req.userId } } };
  } else {
    return res.status(400).json({ error: 'Choose a valid comment action.' });
  }
  const comment = await PreviewComment.findOneAndUpdate(filter, update, { returnDocument: 'after' })
    .select(projection + ' +image').lean();
  if (!comment) return res.status(404).json({ error: 'Comment not found or this action is unavailable.' });
  return res.json({ comment: present(req, comment) });
}

