import express, { type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { RedisRateLimitStore } from '../middleware/RedisRateLimitStore.js';
import { captureWebsite, discoverWebsite, getImport, importErrorMessage, importSummary } from '../services/website-import/service.js';
import WebsiteImport from '../models/WebsiteImport.mongoose.js';
import { validateProjectOwnership } from '../middleware/projectOwnership.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { WebsiteImportError } from '../services/website-import/policy.js';
import { WEBSITE_IMPORT_BUSY } from '../../src/lib/builder/website-import.js';

export const websiteImports = express.Router();
const limiter = rateLimit({ windowMs: 60 * 60_000, limit: 12, keyGenerator: req => req.userId!,
  ...(process.env.REDIS_URI ? { store: new RedisRateLimitStore(process.env.REDIS_URI, 'rate-limit:website-import:') } : {}),
  message: { error: 'The website import limit has been reached. Try again later.' } });
function sendCrawlError(res: Response, error: unknown) {
  const message = importErrorMessage(error);
  if (error instanceof WebsiteImportError && error.code === 'BUSY') return res.status(503).json({ error: message, fields: { code: WEBSITE_IMPORT_BUSY } });
  return res.status(422).json({ error: message });
}
websiteImports.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
websiteImports.post('/discover', limiter, async (req, res) => {
  const controller = new AbortController(); res.once('close', () => controller.abort());
  try { res.json(await discoverWebsite(req.userId!, req.body?.url, req.body?.permission, controller.signal)); }
  catch (error) { sendCrawlError(res, error); }
});
websiteImports.get('/:id', async (req, res) => {
  try {
    const job = await getImport(String(req.params.id), req.userId!);
    const target = job.projectId ? await ProjectMetadata.findOne({ aiProjectId: job.projectId, status: { $ne: 'deleted' } }).select('_id') : null;
    res.json({ ...importSummary(job), targetProjectId: target ? String(target._id) : undefined });
  }
  catch (error) { res.status(404).json({ error: importErrorMessage(error) }); }
});
websiteImports.post('/:id/capture', limiter, async (req, res) => {
  const controller = new AbortController(); res.once('close', () => controller.abort());
  try { res.json(await captureWebsite(String(req.params.id), req.userId!, req.body?.candidateIds, controller.signal)); }
  catch (error) { sendCrawlError(res, error); }
});
websiteImports.post('/:id/bind/:projectId', validateProjectOwnership, async (req, res) => {
  try {
    const job = await getImport(String(req.params.id), req.userId!);
    if (job.status !== 'ready' || !job.manifest) return res.status(409).json({ error: 'Finish reading the selected pages first.' });
    const projectId = String(req.project!.aiProjectId);
    const changed = await WebsiteImport.findOneAndUpdate({ _id: job._id, userId: req.userId, $or: [{ projectId: { $exists: false } }, { projectId }] }, { $set: { projectId, expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000) } }, { returnDocument: 'after' });
    if (!changed) return res.status(409).json({ error: 'This reference is already linked to another project.' });
    res.json({ id: job._id, pages: job.manifest.pages.length, warnings: job.manifest.warnings });
  } catch (error) { res.status(422).json({ error: importErrorMessage(error) }); }
});
