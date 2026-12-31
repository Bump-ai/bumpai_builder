import express from 'express';
import rateLimit from 'express-rate-limit';
import { platformOrigin } from '../services/app-auth/policy.js';
import { shopifyError } from '../services/shopify/connection.js';
import { finishPublicInstall, connectPublicInstall, publicInstallStatus, publicCookie, publicCallbackPath, publicConnectionPath, publicMode } from '../services/shopify/public-install.js';
import { shopifyInstallUrl } from '../services/shopify/installation.js';

export function shopifyCookie(req: express.Request, name: string) {
  return req.headers.cookie?.split(';').map(item => item.trim()).find(item => item.startsWith(name + '='))?.slice(name.length + 1);
}
export const publicCookieOptions = () => ({ httpOnly: true, secure: new URL(platformOrigin()).protocol === 'https:', sameSite: 'lax' as const,
  path: '/api/integrations/shopify', maxAge: 900_000 });
export const shopifyPublicCallbackRoutes = express.Router();
shopifyPublicCallbackRoutes.get('/api/integrations/shopify/start', (_req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const url = publicMode() ? shopifyInstallUrl() : undefined;
  if (!url) { res.status(503).type('text/plain').send('Shopify installation is not available yet. Contact Bump support.'); return; }
  res.redirect(303, url);
});
shopifyPublicCallbackRoutes.get(publicCallbackPath, rateLimit({ windowMs: 60_000, limit: 45 }), async (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  try {
    const result = await finishPublicInstall(new URL(req.originalUrl, platformOrigin()).searchParams, shopifyCookie(req, publicCookie));
    res.redirect(303, result.url);
  } catch (error) { const safe = shopifyError(error); res.status(safe.statusCode).type('text/plain').send(safe.message); }
});
// Mounted ONLY after Bump authentication middleware. A Shopify cookie is not Bump authentication.
export const shopifyPublicAccountRoutes = express.Router();
shopifyPublicAccountRoutes.use(publicConnectionPath, rateLimit({ windowMs: 60_000, limit: 45, keyGenerator: req => req.userId! }));
shopifyPublicAccountRoutes.get(publicConnectionPath, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try { res.json(await publicInstallStatus(shopifyCookie(req, publicCookie), req.userId!)); }
  catch (error) { const safe = shopifyError(error); res.status(safe.statusCode).json({ error: safe.message }); }
});
shopifyPublicAccountRoutes.post(publicConnectionPath, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (req.headers.origin !== platformOrigin()) { res.status(403).json({ error: 'Complete Shopify connection from Bump AI.' }); return; }
  try {
    const result = await connectPublicInstall(shopifyCookie(req, publicCookie), req.userId!, req.body);
    res.clearCookie(publicCookie, { path: '/api/integrations/shopify' });
    res.json(result);
  } catch (error) { const safe = shopifyError(error); res.status(safe.statusCode).json({ error: safe.message }); }
});
