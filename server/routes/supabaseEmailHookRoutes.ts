import express from 'express';
import rateLimit from 'express-rate-limit';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { ProjectSupabaseBinding } from '../models/ProjectSupabaseBinding.mongoose.js';
import { SupabaseError } from '../services/supabase/policy.js';
import { deliverSupabaseAuthEmail, platformAppEmailConfigured } from '../services/supabase/SupabaseAuthEmailService.js';
import { parseSendEmailPayload, SUPABASE_EMAIL_HOOK_PATH, verificationLink, verifySendEmailSignature } from '../services/supabase/SupabaseEmailHook.js';

/**
 * Public endpoint that Supabase Auth calls for every confirmation, recovery and
 * invitation message on a connected project. Only a request signed with that
 * project's derived hook secret is accepted; nothing here trusts the caller's
 * identity claims, and the Supabase origin comes from Bump's stored binding.
 */
const router = express.Router();

interface HookApp { _id?: unknown; name?: string; brandColor?: string }
const APP_FIELDS = 'name brandColor';

/**
 * Supabase stores one hook address per project, so every Bump app sharing a
 * Supabase project calls the address of whichever app connected last. The
 * callback the flow started from identifies the app that actually sent it.
 * A candidate is only trusted when it is bound to the same Supabase project as
 * the request that was signed, so one app can never borrow another's identity.
 */
async function initiatingApp(hookProjectId: string, projectRef: string, redirectTo: string): Promise<HookApp | null> {
  const bound = () => ProjectMetadata.findOne({ _id: hookProjectId, status: { $ne: 'deleted' } }).select(APP_FIELDS).lean() as Promise<HookApp | null>;
  if (!redirectTo) return bound();
  try {
    const host = new URL(redirectTo).hostname;
    const preview = /^proj-([a-f0-9]{24})\./.exec(host);
    const filter = preview
      ? { _id: preview[1] }
      : { $or: [{ customDomain: host }, { publishedSubdomain: host.split('.')[0] }] };
    const candidate = await ProjectMetadata.findOne({ ...filter, status: { $ne: 'deleted' } }).select(APP_FIELDS).lean() as HookApp | null;
    if (candidate && (String(candidate._id) === hookProjectId || await ProjectSupabaseBinding.exists({ projectId: candidate._id, projectRef }))) return candidate;
  } catch (error) {
    // Naming the app is presentation only and never blocks its email.
    console.warn('[SupabaseEmailHook] Could not resolve the initiating app:', error instanceof Error ? error.message : error);
  }
  return bound();
}

/** GoTrue reads this shape and reports the message to the generated app. */
const failure = (res: express.Response, status: number, message: string) =>
  res.status(status).json({ error: { http_code: status, message } });

router.post(`${SUPABASE_EMAIL_HOOK_PATH}/:projectId`,
  rateLimit({
    windowMs: 60_000, limit: 60, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (req) => String(req.params.projectId || 'unknown'),
    handler: (_req, res) => failure(res, 429, 'Too many email requests for this app. Try again shortly.'),
  }),
  express.raw({ type: () => true, limit: '128kb' }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const projectId = String(req.params.projectId || '');
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    try {
      if (!/^[a-f0-9]{24}$/.test(projectId)) return failure(res, 404, 'Unknown app.');
      const headers = {
        id: String(req.header('webhook-id') || ''),
        timestamp: String(req.header('webhook-timestamp') || ''),
        signature: String(req.header('webhook-signature') || ''),
      };
      if (!verifySendEmailSignature(projectId, headers, body)) return failure(res, 401, 'This email request could not be verified.');
      const request = parseSendEmailPayload(body);
      const binding = await ProjectSupabaseBinding.findOne({ projectId }).lean();
      // A local binding uses the local mail catcher and never reaches this hook.
      if (!binding || binding.local) return failure(res, 404, 'This app has no connected Supabase project.');
      if (!platformAppEmailConfigured()) return failure(res, 503, 'Email delivery is not configured for this app yet.');
      const app = await initiatingApp(projectId, binding.projectRef, request.redirectTo);
      // The name reaches a subject line, so it carries no line breaks.
      const appName = (app?.name || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80) || 'your app';
      await deliverSupabaseAuthEmail(request, verificationLink(binding.projectUrl, request), appName, app?.brandColor);
      return res.json({});
    } catch (error) {
      const safe = error instanceof SupabaseError ? error : null;
      if (!safe || safe.statusCode >= 500) {
        console.error('[SupabaseEmailHook] Delivery failed:', error instanceof Error ? error.message : error);
      }
      return failure(res, safe?.statusCode || 500, safe?.message || 'The confirmation email could not be sent.');
    }
  });

export default router;
