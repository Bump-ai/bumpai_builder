import express from 'express';
import rateLimit from 'express-rate-limit';
import * as cookie from 'cookie';
import { randomBytes } from 'node:crypto';
import { ProjectSupabaseBinding } from '../models/ProjectSupabaseBinding.mongoose.js';
import { isLocalMode } from '../local/config.js';
import { connectSupabaseProject, ensureSupabaseEmailDelivery, getLocalSupabasePublicConfig, getSupabaseState, localSupabaseAuthSettings, projectAuthRedirects, supabaseContext } from '../services/supabase/ProjectSupabaseService.js';
import { supabaseBroker } from '../services/supabase/SupabaseBrokerClient.js';
import { oauthCallbackUrl, SupabaseError } from '../services/supabase/policy.js';
import { parseAuthSettingsPatch } from '../services/supabase/SupabaseAuthSettings.js';
import { appUserId, invitationEmail } from '../services/supabase/SupabaseAdminUsers.js';
import projectSupabaseDataRoutes from './projectSupabaseDataRoutes.js';
import { requireSupabaseProjectChoice, requireSupabaseWorkspace } from '../services/supabase/connector-policy.js';

const router = express.Router({ mergeParams: true });
export const supabaseOAuthCookie = (state: string) => `bump_supabase_oauth_${state}`;
const canManage = (req: express.Request) => ['owner', 'admin'].includes(req.userProjectRole || '');
router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
});
const readRequest = (req: express.Request) => req.method === 'GET' || req.method === 'HEAD';
const rateLimitOptions = {
  windowMs: 60_000,
  keyGenerator: (req: express.Request) => req.userId!,
  message: { error: 'Too many Supabase requests. Please wait a minute, then try again.', code: 'SUPABASE_RATE_LIMITED' },
};
// Auth and Data each read several resources when opened. Reading the workspace
// must not exhaust the separate budget for changing its connection or records.
router.use(rateLimit({ ...rateLimitOptions, limit: 180, skip: req => !readRequest(req) }));
router.use(rateLimit({ ...rateLimitOptions, limit: 45, skip: readRequest }));
router.use(async (req, res, next) => {
  if (req.method !== 'GET' && !canManage(req)) return res.status(403).json({ error: 'Only project owners and workspace admins can manage Supabase connections.' });
  if (!readRequest(req) && !(req.method === 'DELETE' && req.path === '/connection')) {
    try { await requireSupabaseWorkspace(String(req.project.workspaceId)); }
    catch (error) {
      if (!(error instanceof SupabaseError)) return next(error);
      return res.status(error.statusCode).json({ error: error.message, code: error.code });
    }
  }
  next();
});
const action = (handler: (req: express.Request, res: express.Response) => Promise<unknown>) => async (req: express.Request, res: express.Response) => {
  try { await handler(req, res); }
  catch (error) {
    const safe = error instanceof SupabaseError ? error : new SupabaseError('Supabase is temporarily unavailable. Try again shortly.');
    res.status(safe.statusCode).json({ error: safe.message, code: safe.code });
  }
};
export const workspaceSupabase = express.Router({ mergeParams: true });
workspaceSupabase.use(rateLimit({ ...rateLimitOptions, limit: 60 }));
workspaceSupabase.get('/organizations', action(async (req, res) => res.json(await supabaseBroker('workspace-organizations', { workspaceId: req.params.workspaceId, userId: req.userId }))));
workspaceSupabase.get('/projects', action(async (req, res) => res.json(await supabaseBroker('workspace-projects', { workspaceId: req.params.workspaceId, userId: req.userId }))));
workspaceSupabase.post('/authorize', action(async (req, res) => {
  const workspaceId = String(req.params.workspaceId);
  const result = await supabaseBroker('workspace-authorize', { workspaceId, userId: req.userId, redirectUri: oauthCallbackUrl() });
  const resultId = req.body?.popup === true ? randomBytes(16).toString('hex') : undefined;
  res.setHeader('Set-Cookie', cookie.stringifySetCookie({ name: supabaseOAuthCookie(result.state), value: [result.state, `workspace-${workspaceId}`, resultId || 'tab'].join('.'),
    httpOnly: true, secure: !isLocalMode(), sameSite: 'lax', path: '/api/integrations/supabase/callback', maxAge: 600 }));
  res.json({ authorizationUrl: result.authorizationUrl, resultId });
}));
const state = (req: express.Request) => getSupabaseState(req.project, req.userId!, canManage(req));

router.use('/data', projectSupabaseDataRoutes);
router.get('/', action(async (req, res) => res.json(await state(req))));
router.post('/authorize', action(async (req, res) => {
  await requireSupabaseProjectChoice(String(req.project.workspaceId), String(req.project._id));
  const result = await supabaseBroker('authorize', { ...supabaseContext(req.project, req.userId!), redirectUri: oauthCallbackUrl() });
  const resultId = req.body?.popup === true ? randomBytes(16).toString('hex') : undefined;
  const value = [result.state, String(req.project._id), resultId || 'tab'].join('.');
  res.setHeader('Set-Cookie', cookie.stringifySetCookie({ name: supabaseOAuthCookie(result.state), value,
    httpOnly: true, secure: !isLocalMode(), sameSite: 'lax', path: '/api/integrations/supabase/callback', maxAge: 600,
  }));
  res.json({ authorizationUrl: result.authorizationUrl, resultId });
}));
router.get('/projects', action(async (req, res) => {
  if (!canManage(req)) throw new SupabaseError('Only owners and admins can choose a Supabase project.', 'SUPABASE_FORBIDDEN', 403);
  await requireSupabaseProjectChoice(String(req.project.workspaceId), String(req.project._id));
  res.json(await supabaseBroker('projects', supabaseContext(req.project, req.userId!)));
}));
router.post('/connection', action(async (req, res) => {
  await connectSupabaseProject(req.project, req.userId!, req.body?.projectRef);
  res.json(await state(req));
}));
router.delete('/connection', action(async (req, res) => {
  await ProjectSupabaseBinding.deleteOne({ projectId: req.project._id });
  res.json(await state(req));
}));
router.patch('/auth-settings', action(async (req, res) => {
  const settings = parseAuthSettingsPatch(req.body);
  const binding = await ProjectSupabaseBinding.findOne({ projectId: req.project._id, workspaceId: req.project.workspaceId });
  if (!binding) throw new SupabaseError('Connect a Supabase project first.', 'SUPABASE_NOT_CONNECTED', 409);
  await supabaseBroker('auth-settings', { ...supabaseContext(req.project, req.userId!), projectRef: binding.projectRef, settings });
  res.json(await state(req));
}));
const userBinding = async (req: express.Request) => {
  if (!canManage(req)) throw new SupabaseError('Only project owners and workspace admins can manage app users.', 'SUPABASE_FORBIDDEN', 403);
  const binding = await ProjectSupabaseBinding.findOne({ projectId: req.project._id, workspaceId: req.project.workspaceId });
  if (!binding) throw new SupabaseError('Connect a Supabase project first.', 'SUPABASE_NOT_CONNECTED', 409);
  return binding;
};
router.get('/users', action(async (req, res) => {
  const binding = await userBinding(req);
  const page = req.query.page === undefined ? 1 : typeof req.query.page === 'string' && /^\d{1,5}$/.test(req.query.page) ? Number(req.query.page) : NaN;
  if (!Number.isInteger(page) || page < 1 || page > 10_000) throw new SupabaseError('Choose a valid user page.', 'SUPABASE_INVALID_PAGE', 400);
  res.json(await supabaseBroker('users', { ...supabaseContext(req.project, req.userId!), projectRef: binding.projectRef, page }));
}));
router.get('/users/signups', action(async (req, res) => {
  const binding = await userBinding(req);
  const days = req.query.days === undefined ? 7 : typeof req.query.days === 'string' ? Number(req.query.days) : NaN;
  res.json(await supabaseBroker('user-signups', { ...supabaseContext(req.project, req.userId!), projectRef: binding.projectRef, days }));
}));
router.post('/users/invite', rateLimit({ ...rateLimitOptions, limit: 5,
  message: { error: 'Too many invitation requests. Please wait a minute before inviting another user.', code: 'SUPABASE_RATE_LIMITED' },
}), action(async (req, res) => {
  const binding = await userBinding(req);
  if (!req.body || Object.keys(req.body).some(key => key !== 'email')) throw new SupabaseError('Enter a valid invitation.', 'SUPABASE_INVALID_EMAIL', 400);
  res.json(await supabaseBroker('invite-user', { ...supabaseContext(req.project, req.userId!), projectRef: binding.projectRef, email: invitationEmail(req.body.email) }));
}));
router.patch('/users/:appUserId/access', action(async (req, res) => {
  const binding = await userBinding(req);
  if (!req.body || Object.keys(req.body).some(key => key !== 'suspended') || typeof req.body.suspended !== 'boolean') {
    throw new SupabaseError('Choose a valid access setting.', 'SUPABASE_INVALID_SETTINGS', 400);
  }
  res.json(await supabaseBroker('user-access', { ...supabaseContext(req.project, req.userId!), projectRef: binding.projectRef,
    appUserId: appUserId(req.params.appUserId), suspended: req.body.suspended }));
}));
router.post('/redirects', action(async (req, res) => {
  const binding = await ProjectSupabaseBinding.findOne({ projectId: req.project._id, workspaceId: req.project.workspaceId });
  if (!binding) throw new SupabaseError('Connect a Supabase project first.', 'SUPABASE_NOT_CONNECTED', 409);
  if (!binding.local) {
    await supabaseBroker('redirects', { ...supabaseContext(req.project, req.userId!), projectRef: binding.projectRef, urls: projectAuthRedirects(req.project) });
    // The same action repairs email delivery for an app connected before Bump
    // began sending its confirmation mail, or after a platform secret rotation.
    await ensureSupabaseEmailDelivery(req.project, req.userId!, binding.projectRef);
  }
  res.json(await state(req));
}));
router.post('/local-connection', action(async (req, res) => {
  if (!isLocalMode()) throw new SupabaseError('Not found.', 'NOT_FOUND', 404);
  const config = await getLocalSupabasePublicConfig();
  if (!config) throw new SupabaseError('Start the local Supabase service with npm run local:supabase.', 'SUPABASE_LOCAL_NOT_READY', 409);
  await requireSupabaseProjectChoice(String(req.project.workspaceId), String(req.project._id));
  await localSupabaseAuthSettings();
  await requireSupabaseProjectChoice(String(req.project.workspaceId), String(req.project._id), true);
  // Automatic local setup can race another tab choosing a hosted project.
  // Insert only: an existing binding must never be replaced by this default.
  await ProjectSupabaseBinding.updateOne({ projectId: req.project._id }, { $setOnInsert: {
    aiProjectId: req.project.aiProjectId, workspaceId: req.project.workspaceId,
    projectRef: 'local', projectName: 'Local Supabase', organizationName: 'Local development',
    projectUrl: config.url, publishableKey: config.publishableKey,
    connectedBy: req.userId, local: true,
  } }, { upsert: true, runValidators: true });
  const binding = await ProjectSupabaseBinding.findOne({ projectId: req.project._id });
  if (!binding?.local || String(binding.workspaceId) !== String(req.project.workspaceId)) {
    throw new SupabaseError('This app already has another database connection.', 'SUPABASE_ALREADY_CONNECTED', 409);
  }
  res.json(await state(req));
}));
export default router;
