import express from 'express';
import { ProjectSupabaseBinding } from '../models/ProjectSupabaseBinding.mongoose.js';
import { supabaseContext } from '../services/supabase/ProjectSupabaseService.js';
import { supabaseBroker } from '../services/supabase/SupabaseBrokerClient.js';
import { SupabaseError } from '../services/supabase/policy.js';
import { getSupabaseDataInstallationStatus } from '../services/supabase/SupabaseDataStatus.js';

const router = express.Router({ mergeParams: true });
const canManage = (req: express.Request) => ['owner', 'admin'].includes(req.userProjectRole || '');
const action = (operation: string, input: (req: express.Request) => Record<string, unknown>) => async (req: express.Request, res: express.Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    // Project readers may inspect schema; actual app records are owner/admin only.
    if (operation !== 'data-schema' && !canManage(req)) {
      throw new SupabaseError('Only project owners and workspace admins can manage app data.', 'SUPABASE_FORBIDDEN', 403);
    }
    const binding = await ProjectSupabaseBinding.findOne({ projectId: req.project._id, workspaceId: req.project.workspaceId });
    if (!binding) throw new SupabaseError('Connect a Supabase project first.', 'SUPABASE_NOT_CONNECTED', 409);
    const result = await supabaseBroker(operation, {
      ...supabaseContext(req.project, req.userId!), projectRef: binding.projectRef, ...input(req),
    });
    res.json(result);
  } catch (error) {
    const safe = error instanceof SupabaseError ? error : new SupabaseError('App data is temporarily unavailable. Try again shortly.');
    res.status(safe.statusCode).json({ error: safe.message, code: safe.code });
  }
};

const bodyField = (req: express.Request, name: string) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).some(key => key !== name)) {
    throw new SupabaseError('Enter valid app data.', 'SUPABASE_INVALID_DATA', 400);
  }
  return req.body[name];
};

router.get('/status', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    res.json(await getSupabaseDataInstallationStatus(req.project, req.userId!));
  } catch (error) {
    const safe = error instanceof SupabaseError ? error : new SupabaseError('App data setup is temporarily unavailable. Try again shortly.');
    res.status(safe.statusCode).json({ error: safe.message, code: safe.code });
  }
});

router.get('/schema', action('data-schema', () => ({})));
router.post('/tables', action('data-create-table', req => ({ definition: req.body })));
router.post('/tables/:table/columns', action('data-add-columns', req => ({ table: req.params.table, columns: bodyField(req, 'columns') })));
router.get('/tables/:table/rows', action('data-rows', req => ({ table: req.params.table, page: req.query.page ?? 1 })));
router.post('/tables/:table/rows', action('data-insert-row', req => ({ table: req.params.table, values: bodyField(req, 'values') })));
router.patch('/tables/:table/rows/:rowId', action('data-update-row', req => ({ table: req.params.table, rowId: req.params.rowId, values: bodyField(req, 'values') })));
router.delete('/tables/:table/rows/:rowId', action('data-delete-row', req => ({ table: req.params.table, rowId: req.params.rowId })));

export default router;
