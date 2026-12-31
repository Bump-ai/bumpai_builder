import express, { type Request } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import Workspace from '../models/Workspace.mongoose.js';
import { ProjectShopify } from '../models/ProjectShopify.mongoose.js';
import { platformOrigin } from '../services/app-auth/policy.js';
import { readShopifyReadiness } from '../services/shopify/readiness.js';
import { requireShopify, shopifySession, knownShopifyStores } from '../services/shopify/connection.js';
import { connectShopifyPreview, createShopifyPreview, getShopifyClaimUrl, readShopifyPreview, readShopifyClaimStatus, getShopifyNativePreviewUrl } from '../services/shopify/preview.js';
import { beginShopifyStoreSelection, finishShopifyStoreSelection, shopifyInstallPath, shopifySelectionCookie } from '../services/shopify/installation.js';
import { beginShopifyAuthorization, disconnectShopify, finishShopifyAuthorization, shopifyCallbackPath, shopifyConfigured, shopifyEnabled, shopifyError, shopifyFail, shopifyManager, shopifyState, shopifyWorkspaceAccess } from '../services/shopify/connection.js';
import { beginPublicInstall, publicMode, publicCookie } from '../services/shopify/public-install.js';
import { publicCookieOptions } from './shopifyPublicRoutes.js';
import { listShopifyMerchantApps, saveShopifyMerchantApp, shopifyMerchantAppsEnabled } from '../services/shopify/merchant-apps.js';

function action(run: (req: Request) => unknown) {
  return async (req: Request, res: express.Response) => {
    res.set('Cache-Control', 'private, no-store');
    try { res.json(await run(req)); }
    catch (error) { const safe = shopifyError(error); res.status(safe.statusCode).json({ error: safe.message }); }
  };
}
const userLimit = () => rateLimit({ windowMs: 60_000, limit: 65, keyGenerator: req => req.userId! });
export const shopifyWorkspaceRoutes = express.Router({ mergeParams: true });
shopifyWorkspaceRoutes.use(userLimit());
shopifyWorkspaceRoutes.get('/', action(async req => {
  const id = String(req.params.workspaceId), canManage = await shopifyWorkspaceAccess(id, req.userId!);
  return { enabled: await shopifyEnabled(id), configured: shopifyConfigured(), canManage, merchantApps: shopifyMerchantAppsEnabled() };
}));
shopifyWorkspaceRoutes.patch('/', action(async req => {
  const id = String(req.params.workspaceId);
  if (!await shopifyWorkspaceAccess(id, req.userId!)) throw shopifyFail('Only workspace owners and admins can manage Shopify.', 403);
  const { enabled } = z.strictObject({ enabled: z.boolean() }).parse(req.body);
  await Workspace.updateOne({ _id: id }, { $set: { shopifyConnectorEnabled: enabled } });
  return { enabled, configured: shopifyConfigured(), canManage: true, merchantApps: shopifyMerchantAppsEnabled() };
}));
async function merchantAppWorkspace(req: Request) {
  const id = String(req.params.workspaceId);
  if (!await shopifyWorkspaceAccess(id, req.userId!)) throw shopifyFail('Only workspace owners and admins can manage Shopify apps.', 403);
  if (!shopifyMerchantAppsEnabled()) throw shopifyFail('Shopify app setup is unavailable.', 404);
  await requireShopify(id);
  return id;
}
shopifyWorkspaceRoutes.get('/apps', action(async req => listShopifyMerchantApps(await merchantAppWorkspace(req))));
shopifyWorkspaceRoutes.post('/apps', action(async req => {
  if (req.headers.origin !== platformOrigin()) throw shopifyFail('Save the app from your Bump AI workspace.', 403);
  return saveShopifyMerchantApp(await merchantAppWorkspace(req), req.body);
}));

export const shopifyProjectRoutes = express.Router({ mergeParams: true });
shopifyProjectRoutes.use(userLimit());
shopifyProjectRoutes.get('/', action(req => shopifyState(req.project, req.userId!, shopifyManager(req.userProjectRole))));
shopifyProjectRoutes.get('/stores', action(req => knownShopifyStores(req.project, req.userId!)));
function previewAction(run: (req: Request, requestId: string) => unknown) {
  return action(req => {
    if (!shopifyManager(req.userProjectRole)) throw shopifyFail('Only owners and admins can set up a Shopify preview store.', 403);
    return run(req, String(req.params.requestId));
  });
}
shopifyProjectRoutes.get('/preview/:requestId', previewAction((req, id) => readShopifyPreview(req.project, req.userId!, id)));
shopifyProjectRoutes.post('/preview/:requestId', previewAction((req, id) => createShopifyPreview(req.project, req.userId!, id, req.body)));
shopifyProjectRoutes.post('/preview/:requestId/connect', previewAction((req, id) => connectShopifyPreview(req.project, req.userId!, id)));
shopifyProjectRoutes.post('/preview/:requestId/claim', previewAction((req, id) => getShopifyClaimUrl(req.project, req.userId!, id)));
shopifyProjectRoutes.post('/claim', previewAction(req => getShopifyClaimUrl(req.project, req.userId!)));
shopifyProjectRoutes.get('/claim-status', previewAction(req => readShopifyClaimStatus(req.project, req.userId!)));
shopifyProjectRoutes.get('/preview/:requestId/claim-status', previewAction((req, id) => readShopifyClaimStatus(req.project, req.userId!, id)));
shopifyProjectRoutes.post('/native-preview', previewAction(req => getShopifyNativePreviewUrl(req.project, req.userId!)));
shopifyProjectRoutes.post('/preview/:requestId/native-preview', previewAction((req, id) => getShopifyNativePreviewUrl(req.project, req.userId!, id)));
shopifyProjectRoutes.post('/select-store', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    if (!shopifyManager(req.userProjectRole)) throw shopifyFail('Only owners and admins can select a Shopify store.', 403);
    const { requestId } = z.strictObject({ requestId: z.string().regex(/^[a-f0-9]{24}$/) }).parse(req.body);
    const { state, url } = await beginShopifyStoreSelection(req.project, req.userId!, requestId);
    res.cookie(shopifySelectionCookie, state, { httpOnly: true, secure: new URL(platformOrigin()).protocol === 'https:', sameSite: 'lax', path: '/api/integrations/shopify', maxAge: 900_000 });
    res.json({ url });
  } catch (error) { const safe = shopifyError(error); res.status(safe.statusCode).json({ error: safe.message }); }
});
shopifyProjectRoutes.get('/readiness', action(async req => {
  await requireShopify(String(req.project.workspaceId));
  if (!['owner', 'admin', 'editor'].includes(req.userProjectRole ?? '')) throw shopifyFail('You do not have access to check Shopify setup.', 403);
  const session = await shopifySession(String(req.project._id), req.userId!);
  if (!session) throw shopifyFail('Authorize your Shopify account from the Shopify connector to check store setup.', 401);
  return readShopifyReadiness(session.admin, session.store);
}));
shopifyProjectRoutes.post('/authorize', action(async req => {
  if (publicMode()) throw shopifyFail('Choose your store through Shopify to authorize this app.', 409);
  const role = req.userProjectRole;
  if (!(shopifyManager(role) || role === 'editor' && await ProjectShopify.exists({ projectId: String(req.project._id) })))
    throw shopifyFail('Only owners and admins can connect a new Shopify store.', 403);
  return beginShopifyAuthorization(req.project, req.userId!, req.body);
}));
shopifyProjectRoutes.post('/disconnect', action(async req => {
  if (!shopifyManager(req.userProjectRole)) throw shopifyFail('Only owners and admins can disconnect Shopify.', 403);
  z.strictObject({ confirmation: z.literal('DISCONNECT') }).parse(req.body);
  await disconnectShopify(String(req.project._id));
  return { disconnected: true };
}));

export const shopifyOAuthRoutes = express.Router();
shopifyOAuthRoutes.get(shopifyInstallPath, rateLimit({ windowMs: 60_000, limit: 45 }), async (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  try {
    const state = req.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(shopifySelectionCookie + '='))?.slice(shopifySelectionCookie.length + 1);
    if (publicMode()) {
      const result = await beginPublicInstall(new URL(req.originalUrl, platformOrigin()).searchParams, state);
      res.cookie(publicCookie, result.browser, publicCookieOptions());
      res.clearCookie(shopifySelectionCookie, { path: '/api/integrations/shopify' });
      res.redirect(303, result.url);
      return;
    }
    const { url } = await finishShopifyStoreSelection(new URL(req.originalUrl, platformOrigin()).searchParams, state);
    res.clearCookie(shopifySelectionCookie, { path: '/api/integrations/shopify' });
    res.redirect(303, url);
  } catch (error) {
    const safe = shopifyError(error);
    res.status(safe.statusCode).type('text/plain').send(safe.message + ' Return to Bump AI to try again.');
  }
});
shopifyOAuthRoutes.get(shopifyCallbackPath, rateLimit({ windowMs: 60_000, limit: 45 }), async (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  try {
    if (publicMode()) throw shopifyFail('Start installation from Shopify for this app.', 409);
    const result = await finishShopifyAuthorization(new URL(req.originalUrl, platformOrigin()).searchParams);
    res.redirect(303, 'authorizeUrl' in result ? result.authorizeUrl : new URL('/projects/' + result.projectId + '/builder?shopify=connected', platformOrigin()).href);
  } catch (error) {
    const safe = shopifyError(error);
    res.status(safe.statusCode).type('text/plain').send(safe.message + ' Return to Bump AI to try again.');
  }
});
