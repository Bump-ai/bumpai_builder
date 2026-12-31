/** Dedicated, credential-free crawler process. Never run inside a Builder runner. */
import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { WebsiteCrawler } from './services/website-import/crawler.js';
import { WebsiteImportError } from './services/website-import/policy.js';

const token = process.env.WEBSITE_IMPORT_WORKER_TOKEN;
if (!token || token.length < 32) throw new Error('Set a dedicated WEBSITE_IMPORT_WORKER_TOKEN of at least 32 characters.');
const concurrency = Number(process.env.WEBSITE_IMPORT_WORKER_CONCURRENCY ?? 2);
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 3) throw new Error('Set WEBSITE_IMPORT_WORKER_CONCURRENCY to an integer from 1 to 3.');
const input = z.object({ operation: z.enum(['discover', 'capture']), url: z.string().max(2048), candidates: z.array(z.object({ id: z.string().uuid(), url: z.string().max(2048), route: z.string().max(2048), label: z.string().max(100), source: z.enum(['starting page', 'navigation', 'sitemap']), blocked: z.string().optional() }).strict()).max(5) }).strict();
const app = express();
app.disable('x-powered-by');
let active = 0;
let draining = false;
app.get('/health', (_req, res) => res.status(draining ? 503 : 200).json({ ok: !draining }));
app.use((req, res, next) => {
  const supplied = Buffer.from(req.headers.authorization || ''), expected = Buffer.from(`Bearer ${token}`);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return res.sendStatus(403);
  next();
});
app.use(express.json({ limit: '64kb' }));
app.post('/crawl', async (req, res) => {
  const parsed = input.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid website import request.' });
  if (draining || active >= concurrency) return res.status(503).json({ code: 'BUSY', error: 'Website imports are at capacity. Try again shortly.' });
  active++;
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  try {
    const { operation, url, candidates } = parsed.data;
    const crawler = new WebsiteCrawler(url, { signal: controller.signal, screenshots: true });
    res.json(operation === 'discover' ? await crawler.discover(url) : await crawler.capture(candidates));
  } catch (error) {
    res.status(422).json({ error: error instanceof WebsiteImportError ? error.message : 'The website could not be read safely. Import stopped; upload a ZIP or screenshots instead.' });
  } finally { active--; }
});
const server = app.listen(Number(process.env.PORT || 3210), '0.0.0.0');
const drain = () => {
  if (draining) return;
  draining = true;
  server.close();
};
process.on('SIGTERM', drain);
process.on('SIGINT', drain);
