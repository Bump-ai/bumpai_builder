import express from 'express';
import rateLimit from 'express-rate-limit';
import { SupabaseManagementService } from '../services/supabase/SupabaseManagementService.js';
import { SupabaseError } from '../services/supabase/policy.js';
import { requireNoNativeDatabase, requireSupabaseProjectChoice, requireSupabaseWorkspace } from '../services/supabase/connector-policy.js';

const router = express.Router();
// Instantiate lazily: an unconfigured integration must not prevent broker startup.
let service: SupabaseManagementService | undefined;
const dataOperations = ['security-catalog', 'user-signups', 'data-schema', 'data-create-table', 'data-add-columns', 'data-rows', 'data-insert-row', 'data-update-row', 'data-delete-row', 'data-import-examples'];
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
router.use(rateLimit({ windowMs: 60_000, limit: 200,
  message: { error: 'Too many Supabase requests. Please wait a minute, then try again.', code: 'SUPABASE_RATE_LIMITED' },
}));
router.post('/:operation', async (req, res) => {
  service ||= new SupabaseManagementService();
  const operation = String(req.params.operation);
  const input = req.body || {};
  try {
    if (operation === 'complete') {
      if (typeof input.state !== 'string' || !/^[\w-]{43}$/.test(input.state) || (input.code != null && (typeof input.code !== 'string' || input.code.length > 4096))) throw new SupabaseError('Invalid connection request.', 'SUPABASE_INVALID_REQUEST', 400);
      return res.json(await service.complete(input.state, input.code));
    }
    if (operation === 'workspace-authorize' || operation === 'workspace-organizations' || operation === 'workspace-projects') {
      if (typeof input.workspaceId !== 'string' || !/^[a-f0-9]{24}$/.test(input.workspaceId) || typeof input.userId !== 'string' || !input.userId) throw new SupabaseError('Invalid connection request.', 'SUPABASE_INVALID_REQUEST', 400);
      const context = { workspaceId: input.workspaceId, userId: input.userId };
      if (operation === 'workspace-authorize') return res.json(await service.authorize(context, input.redirectUri));
      if (operation === 'workspace-projects') return res.json(await service.workspaceProjects(context));
      return res.json(await service.workspaceOrganizations(context));
    }
    if (!['status', 'authorize', 'projects', 'project', 'auth', 'auth-settings', 'email-delivery', 'users', 'invite-user', 'user-access', 'redirects', 'function-data', ...dataOperations].includes(operation) ||
        !/^[a-f0-9]{24}$/.test(input.workspaceId) || !/^[a-f0-9]{24}$/.test(input.projectId) || typeof input.userId !== 'string') {
      throw new SupabaseError('Invalid connection request.', 'SUPABASE_INVALID_REQUEST', 400);
    }
    await service.authorizeContext(input, !['status', 'auth', 'data-schema', 'security-catalog'].includes(operation));
    if (['projects', 'project'].includes(operation)) await requireSupabaseProjectChoice(input.workspaceId, input.projectId);
    else if (!['status', 'authorize'].includes(operation)) await requireNoNativeDatabase(input.projectId);
    if (!['status', 'auth', 'users', 'user-signups', 'data-schema', 'data-rows', 'security-catalog'].includes(operation)) await requireSupabaseWorkspace(input.workspaceId);
    if (operation === 'function-data') return res.json(await service.functionData(input, input));
    if (dataOperations.includes(operation)) return res.json(await service.data(input, input.projectRef, operation, input));
    switch (operation) {
      case 'status': return res.json(await service.status(input));
      case 'authorize': return res.json(await service.authorize(input, input.redirectUri));
      case 'projects': return res.json(await service.projects(input));
      case 'project': return res.json(await service.project(input, input.projectRef));
      case 'auth': return res.json(await service.auth(input, input.projectRef));
      case 'email-delivery': return res.json(await service.emailDelivery(input, input.projectRef));
      case 'users': return res.json(await service.users(input, input.projectRef, input.page));
      case 'invite-user': return res.json(await service.inviteUser(input, input.projectRef, input.email));
      case 'user-access': return res.json(await service.userAccess(input, input.projectRef, input.appUserId, input.suspended));
      case 'auth-settings': {
        await service.updateAuthSettings(input, input.projectRef, input.settings);
        return res.json({ updated: true });
      }
      case 'redirects': {
        if (!Array.isArray(input.urls) || input.urls.length > 12 || input.urls.some((value: unknown) => typeof value !== 'string')) throw new SupabaseError('Invalid callback URLs.', 'SUPABASE_INVALID_REQUEST', 400);
        return res.json(await service.redirects(input, input.projectRef, input.urls));
      }
    }
  } catch (error) {
    const safe = error instanceof SupabaseError ? error : new SupabaseError('Supabase connection is temporarily unavailable.');
    return res.status(safe.statusCode).json({ error: safe.message, code: safe.code });
  }
});
export default router;
