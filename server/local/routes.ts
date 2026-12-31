import express, { type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { analyticsScriptPath, analyticsEventPath, analyticsScriptTag, analyticsScript } from '../services/publishedAnalyticsTracker.mjs';
import { recordPageView } from '../services/projectTraffic.js';
import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { injectDocumentScript, previewInteractionsHtml, previewInteractionsPath } from '../agent/preview-interactions-html.js';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import { parseCookie as parseCookies } from 'cookie';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import { authorizeInternalPreview } from '../middleware/internalPreviewAccess.js';
import { validateProjectOwnership } from '../middleware/projectOwnership.js';
import { createStorage, verifyLocalArtifactToken } from './storage.js';
import { getLocalIdentity, verifyLocalAccessToken } from './auth.js';
import { isLocalMode } from './config.js';
import { resolveInternalPreviewPrefix, resolveRunPreviewPrefix } from '../services/projectStorage.js';

import { localContentOrigin, localPreviewUrl, localPublishedUrl } from './contentUrls.js';
export { localContentOrigin, localPublishedUrl } from './contentUrls.js';

function publishedSecret(): string {
  const secret = process.env.PUBLISHED_SITE_SECRET;
  if (!secret || secret.length < 32) throw new Error('PUBLISHED_SITE_SECRET must contain at least 32 characters');
  return secret;
}

export async function canReadPublished(project: any, userId: string | null): Promise<boolean> {
  if (project.publishVisibility === 'public' || !project.publishVisibility) return true;
  if (!userId) return false;
  if (project.publishVisibility === 'workspace' && project.workspaceId) {
    if (await WorkspaceMember.exists({ workspaceId: project.workspaceId, userId })) return true;
  }
  if (project.publishVisibility === 'selected' && project.publishAllowedMembers?.includes(userId)) return true;
  return Boolean(project.sharedWith?.some((member: any) => member.userId === userId));
}

export function resolveLocalPublishedReturnTo(subdomain: string, value?: unknown): URL | null {
  try {
    const base = new URL(localPublishedUrl(subdomain));
    if (value === undefined) return base;
    if (typeof value !== 'string' || !value || /[\\\r\n]/.test(value) || value.startsWith('//')) return null;
    const target = new URL(value, base);
    if (target.origin !== base.origin || target.username || target.password) return null;
    target.searchParams.delete('__bumpai_auth');
    return target;
  } catch { return null; }
}

function publishedAuthPath(subdomain: string, returnTo: URL): string {
  return `/api/local/published-auth?${new URLSearchParams({ subdomain, returnTo: returnTo.toString() })}`;
}

export const localRoutes = express.Router();
localRoutes.use((_req, res, next) => isLocalMode() ? next() : res.status(404).end());

localRoutes.get('/artifacts/:token', async (req, res) => {
  const claim = verifyLocalArtifactToken(String(req.params.token));
  if (!claim) return res.status(403).json({ error: 'Invalid or expired artifact URL' });
  try {
    const file = createStorage().bucket(claim.bucket).file(claim.object);
    const [metadata] = await file.getMetadata();
    if (String(metadata.generation) !== claim.generation) return res.status(409).json({ error: 'Artifact generation changed' });
    res.setHeader('Content-Type', metadata.contentType || 'application/octet-stream');
    res.setHeader('Content-Length', String(metadata.size));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('x-goog-generation', claim.generation);
    const checksum = [metadata.crc32c ? `crc32c=${metadata.crc32c}` : '', metadata.md5Hash ? `md5=${metadata.md5Hash}` : ''].filter(Boolean).join(',');
    if (checksum) res.setHeader('x-goog-hash', checksum);
    file.createReadStream({ decompress: false }).on('error', () => res.destroy()).pipe(res);
  } catch (error: any) {
    if (!res.headersSent) res.status(error.code === 404 ? 404 : 500).json({ error: 'Artifact unavailable' });
  }
});

localRoutes.get('/published-auth', async (req, res) => {
  try {
    const subdomain = typeof req.query.subdomain === 'string' ? req.query.subdomain : '';
    const returnTo = resolveLocalPublishedReturnTo(subdomain, req.query.returnTo);
    if (!returnTo) return res.status(400).send('Invalid published return URL');
    const project = await ProjectMetadata.findOne({ publishedSubdomain: subdomain, publishedUrl: { $type: 'string', $ne: '' }, status: { $ne: 'deleted' } }).lean();
    if (!project) return res.status(404).send('Published site not found');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const identity = getLocalIdentity(req);
    if (!identity) {
      const app = process.env.BUMP_LOCAL_APP_ORIGIN || 'http://localhost:3100';
      return res.redirect(`${app}/auth/login?returnTo=${encodeURIComponent(publishedAuthPath(subdomain, returnTo))}`);
    }
    if (!await canReadPublished(project, identity.sub)) return res.status(403).send('You do not have access to this published site');
    const token = jwt.sign({ sub: identity.sub, projectId: String(project._id), purpose: 'local-published-handoff', returnTo: returnTo.toString() }, publishedSecret(), { algorithm: 'HS256', audience: 'bump-local-content', expiresIn: 120 });
    const handoff = new URL(returnTo);
    handoff.searchParams.set('__bumpai_auth', token);
    return res.redirect(handoff.toString());
  } catch { return res.status(500).send('Published authentication unavailable'); }
});

const MIME: Record<string, string> = { html: 'text/html', js: 'application/javascript', mjs: 'application/javascript', css: 'text/css', json: 'application/json', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', gif: 'image/gif', avif: 'image/avif', wasm: 'application/wasm', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', pdf: 'application/pdf', txt: 'text/plain' };

async function serveStoredSite(req: Request, res: Response, bucketName: string, prefix: string, privateSite: boolean, preview = false, track = false): Promise<void> {
  const requested = decodeURIComponent(String(req.params.filePath || 'index.html'));
  if (requested.split('/').some((part) => part === '..') || requested.includes('\\')) { res.status(400).end(); return; }
  const path = requested.replace(/^\/+/, '') || 'index.html';
  const bucket = createStorage().bucket(bucketName);
  let file = bucket.file(`${prefix}${path}`);
  let [exists] = await file.exists();
  if (!exists && !/\.[^/]+$/.test(path)) { file = bucket.file(`${prefix}index.html`); [exists] = await file.exists(); }
  if (!exists) { res.status(404).send('This app has not been built yet'); return; }
  const [metadata] = await file.getMetadata();
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const contentType = MIME[ext] || metadata.contentType || 'application/octet-stream';
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', privateSite ? 'private, no-store' : (metadata.cacheControl || 'public, max-age=0, must-revalidate'));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', preview || privateSite ? 'no-referrer' : 'strict-origin-when-cross-origin');
  if (track && req.method === 'GET' && ext === 'html') {
    await pipeline(file.createReadStream(), injectDocumentScript(analyticsScriptTag), res);
    return;
  }
  if (preview && req.method === 'GET' && req.headers['sec-fetch-dest'] === 'iframe' && ext === 'html') {
    await pipeline(file.createReadStream(), previewInteractionsHtml(), res);
    return;
  }
  file.createReadStream().on('error', () => res.destroy()).pipe(res);
}

let contentServer: Server | undefined;
export async function startLocalContentServer(): Promise<Server | undefined> {
  if (!isLocalMode()) return undefined;
  if (contentServer) return contentServer;
  const app = express();
  app.get('/health', (req, res, next) => ['localhost', '127.0.0.1'].includes(req.hostname)
    ? res.json({ status: 'ok', service: 'local-content' }) : next('route'));
  app.post(analyticsEventPath, rateLimit({ windowMs: 60_000, limit: 600 }), express.text({ type: 'text/plain', limit: '1kb' }), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const match = /^([a-z0-9][a-z0-9-]{0,62})\.published\.bump\.localhost$/.exec(req.hostname);
    if (!match) return res.sendStatus(404);
    if (req.get('Origin') !== new URL(localPublishedUrl(match[1])).origin || req.get('Sec-Fetch-Site') !== 'same-origin') return res.sendStatus(403);
    if (req.get('Sec-GPC') === '1' || req.get('DNT') === '1') return res.status(204).end();
    const project = await ProjectMetadata.findOne({
      publishedSubdomain: match[1], publishedUrl: { $type: 'string', $ne: '' }, lastPublishedAt: { $type: 'date' },
      status: { $ne: 'deleted' }, visitorAnalyticsEnabled: { $ne: false },
      $or: [{ publishVisibility: 'public' }, { publishVisibility: { $exists: false } }],
    }).select('_id').lean();
    if (!project) return res.sendStatus(404);
    let view;
    try { view = JSON.parse(req.body); } catch { return res.sendStatus(400); }
    await recordPageView(String(project._id), view, (req.get('User-Agent') || '').slice(0, 384), '');
    return res.status(204).end();
  });
  // Preserve old bookmarks while serving every app unchanged at its origin root.
  app.get(/^\/(preview|published)\/([^/]+)(?:\/(.*))?$/, (req, res, next) => {
    if (!['localhost', '127.0.0.1'].includes(req.hostname)) return next('route');
    try {
      const target = new URL(req.params[0] === 'preview'
        ? localPreviewUrl(String(req.params[1])) : localPublishedUrl(String(req.params[1])));
      target.pathname = `/${req.params[2] || ''}`;
      target.search = new URL(req.originalUrl, localContentOrigin()).search;
      return res.redirect(target.toString());
    } catch { return res.status(400).end(); }
  });
  app.get(/^\/(.*)$/, (req, res, next) => {
    const match = /^(?:preview-([a-f0-9]{24})|proj-([a-f0-9]{24})-([a-f0-9]{32}))\.bump\.localhost$/.exec(req.hostname);
    if (!match) return next('route');
    req.params.projectId = match[1] || match[2];
    req.params.previewId = match[3];
    req.params.filePath = req.params[0];
    return next();
  }, authorizeInternalPreview, validateProjectOwnership, async (req, res) => {
    try {
      const project = req.project;
      if (typeof req.query.token === 'string') {
        // Host-only cookies prevent one project's scripts reading another's token.
        res.cookie(`preview_token_${req.params.projectId}`, req.query.token, {
          httpOnly: true, sameSite: 'lax', path: '/', maxAge: 60 * 60_000,
        });
        const target = new URL(req.originalUrl, localPreviewUrl(String(req.params.projectId), req.params.previewId as string | undefined));
        target.searchParams.delete('token');
        res.setHeader('Referrer-Policy', 'no-referrer');
        return res.redirect(target.toString());
      }
      if (`/${req.params.filePath}` === previewInteractionsPath) {
        return res.set('Cache-Control', 'private, no-store').sendFile(resolve('public/preview-interactions.js'));
      }
      const bucketName = process.env.GCP_BUCKET_NAME || 'bump-local-projects';
      const prefix = typeof req.params.previewId === 'string'
        ? await resolveRunPreviewPrefix(project.aiProjectId.toString(), req.params.previewId)
        : await resolveInternalPreviewPrefix(project.aiProjectId.toString(), createStorage().bucket(bucketName));
      if (!prefix) return res.status(404).send('Saved run preview not found.');
      await serveStoredSite(req, res, bucketName, prefix, true, true);
    } catch { if (!res.headersSent) res.status(500).send('Preview unavailable'); }
  });
  app.get(/^\/(.*)$/, async (req, res) => {
    try {
      const match = /^([a-z0-9][a-z0-9-]{0,62})\.published\.bump\.localhost$/.exec(req.hostname);
      if (!match) return res.status(404).send('Local site not found');
      const subdomain = match[1]; req.params.filePath = req.params[0];
      const project = await ProjectMetadata.findOne({ publishedSubdomain: subdomain, publishedUrl: { $type: 'string', $ne: '' }, status: { $ne: 'deleted' } }).lean();
      if (!project) return res.status(404).send('Published site not found');
      const base = '/';
      const cookieName = `bump_published_${subdomain}`;
      if (typeof req.query.__bumpai_auth === 'string') {
        const claims = jwt.verify(req.query.__bumpai_auth, publishedSecret(), { algorithms: ['HS256'], audience: 'bump-local-content' }) as JwtPayload;
        const returnTo = resolveLocalPublishedReturnTo(subdomain, claims.returnTo);
        if (claims.purpose !== 'local-published-handoff' || claims.projectId !== String(project._id) || typeof claims.returnTo !== 'string' || !returnTo || !await canReadPublished(project, claims.sub || null)) return res.status(403).send('Access denied');
        const token = jwt.sign({ sub: claims.sub, projectId: String(project._id), purpose: 'local-published-session' }, publishedSecret(), { algorithm: 'HS256', audience: 'bump-local-content', expiresIn: 15 * 60 });
        res.cookie(cookieName, token, { httpOnly: true, sameSite: 'lax', path: base, maxAge: 15 * 60_000 });
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        return res.redirect(returnTo.toString());
      }
      let userId: string | null = null;
      try {
        const bearer = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
        if (bearer) userId = verifyLocalAccessToken(bearer).sub;
        else {
          const token = parseCookies(req.headers.cookie || '')[cookieName];
          if (token) {
            const claims = jwt.verify(token, publishedSecret(), { algorithms: ['HS256'], audience: 'bump-local-content' }) as JwtPayload;
            if (claims.purpose === 'local-published-session' && claims.projectId === String(project._id)) userId = claims.sub || null;
          }
        }
      } catch { /* An invalid identity never grants access. */ }
      if (!await canReadPublished(project, userId)) {
        if (req.headers.authorization || req.headers.accept?.includes('application/json')) return res.status(403).send('Access denied');
        const returnTo = resolveLocalPublishedReturnTo(subdomain, req.originalUrl);
        if (!returnTo) return res.status(400).send('Invalid published return URL');
        const appOrigin = process.env.BUMP_LOCAL_APP_ORIGIN || 'http://localhost:3100';
        return res.redirect(`${appOrigin}${publishedAuthPath(subdomain, returnTo)}`);
      }
      const privateSite = (project.publishVisibility ?? 'public') !== 'public';
      const track = !privateSite && project.visitorAnalyticsEnabled !== false;
      if (track && req.path === analyticsScriptPath) {
        return res.set('X-Content-Type-Options', 'nosniff').set('Cache-Control', 'public, max-age=300').type('application/javascript').send(analyticsScript);
      }
      await serveStoredSite(req, res, process.env.GCP_PUBLISHED_BUCKET_NAME || 'bump-local-published', `project-${subdomain}/`, privateSite, false, track);
    } catch { if (!res.headersSent) res.status(403).send('Published site access unavailable'); }
  });
  app.use((error: any, _req: Request, res: Response, _next: express.NextFunction) => res.status(error.status || 500).json({ error: 'Content access denied' }));
  const origin = new URL(localContentOrigin());
  if (!['127.0.0.1', 'localhost'].includes(origin.hostname) || origin.protocol !== 'http:') throw new Error('Local content must listen on a loopback HTTP origin');
  return new Promise((resolve, reject) => {
    contentServer = app.listen(Number(origin.port) || 3102, origin.hostname, () => resolve(contentServer));
    contentServer.once('error', reject);
  });
}
