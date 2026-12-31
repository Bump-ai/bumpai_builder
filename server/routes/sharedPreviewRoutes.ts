import express from 'express';
import rateLimit from 'express-rate-limit';
import { openPreviewShare, previewGuestId, sharedPreviewLink } from '../services/SharedPreview.js';
import * as comments from '../controllers/previewComments.js';

const router = express.Router();
router.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false }));
router.use(async (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  const token = req.get('authorization')?.match(/^Preview ([\w.-]+)$/)?.[1];
  const guest = req.get('x-preview-guest');
  if (!token || !guest || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(guest)) {
    return res.status(401).json({ error: 'This preview link is unavailable.' });
  }
  const access = await openPreviewShare(token);
  if (!access) return res.status(401).json({ error: 'This preview link has expired or been revoked.' });
  const { project, share, secret } = access;
  req.project = project;
  req.previewCommentShareId = share.tokenId;
  req.userId = previewGuestId(secret, share.tokenId, guest);
  if (req.method === 'GET' && req.path === '/session') {
    return res.json({
      projectId: String(project._id), title: project.name, viewerId: req.userId,
      allowComments: share.allowComments === true, previewUrl: sharedPreviewLink(String(project._id), token),
    });
  }
  if (share.allowComments !== true) return res.status(403).json({ error: 'Comments are turned off for this preview link.' });
  next();
});
router.get('/comments', comments.listPreviewComments);
router.post('/comments', comments.addPreviewComment);
router.get('/comments/:commentId', comments.getPreviewComment);
router.post('/comments/:commentId/replies', comments.replyToPreviewComment);
router.patch('/comments/:commentId/messages/:messageId', comments.updatePreviewCommentMessage);

export default router;
