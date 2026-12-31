import express from 'express';
import * as cookie from 'cookie';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { supabaseBroker } from '../services/supabase/SupabaseBrokerClient.js';
import { appOrigin } from '../services/supabase/policy.js';
import { supabaseOAuthCookie } from './projectSupabaseRoutes.js';
import { isLocalMode } from '../local/config.js';

const router = express.Router();
const validTarget = (target: unknown): target is string => typeof target === 'string' && /^(?:workspace-)?[a-f0-9]{24}$/.test(target);
const returnPath = (target: string, status: string) => target.startsWith('workspace-') ? `/dashboard?connector=supabase&supabase=${status}` : `/projects/${target}/builder?supabase=${status}`;
router.get('/callback/result', (req, res) => {
  const { resultId, projectId, status } = req.query;
  if (typeof resultId !== 'string' || !/^[a-f0-9]{32}$/.test(resultId) ||
      !validTarget(projectId) ||
      (status !== 'connected' && status !== 'error')) return res.sendStatus(400);
  const nonce = randomBytes(16).toString('base64');
  res.set({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'none'; frame-ancestors 'none'; script-src 'nonce-${nonce}'`,
  });
  return res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Supabase connection</title>
    <p>${status === 'connected' ? 'Supabase organization linked.' : 'Supabase authorization did not complete.'}</p>
    <a href="${returnPath(projectId, status).replaceAll('&', '&amp;')}">Return to Bump AI</a>
    <script nonce="${nonce}">const channel = new BroadcastChannel('bump:supabase:${resultId}');
      channel.postMessage(${JSON.stringify(status)}); channel.close();</script></html>`);
});
router.get('/callback/local', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (!isLocalMode()) return res.sendStatus(404);
  const { state, code, error } = req.query;
  const validState = typeof state === 'string' && /^[\w-]{43}$/.test(state);
  const validCode = typeof code === 'string' && /^[\x21-\x7e]{1,4096}$/.test(code);
  const validError = typeof error === 'string' && /^[A-Za-z0-9_]{1,128}$/.test(error);
  // Arrays/objects from duplicate or nested parameters fail these string tests.
  // Error descriptions and user-provided destinations are never forwarded.
  if (!validState || !((validCode && error === undefined) || (validError && code === undefined))) {
    return res.status(400).send('This Supabase connection request is invalid or expired. Return to Bump and connect again.');
  }
  const destination = new URL(`${appOrigin()}/api/integrations/supabase/callback`);
  destination.searchParams.set('state', state);
  if (validCode) destination.searchParams.set('code', code);
  else destination.searchParams.set('error', error as string);
  // Do not exchange/consume state or change cookies on the localhost relay.
  // The next request reaches the canonical host and its existing cookie check.
  res.status(302).setHeader('Location', destination.toString());
  return res.end();
});
router.get('/callback', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  if (!/^[\w-]{43}$/.test(state)) return res.status(400).send('This Supabase connection request is invalid or expired. Return to Bump and connect again.');
  const cookieName = supabaseOAuthCookie(state);
  const [saved, projectId, resultId] = (cookie.parseCookie(req.headers.cookie || '')[cookieName] || '').split('.');
  if (!/^[\w-]{43}$/.test(state) || !/^[\w-]{43}$/.test(saved) || !timingSafeEqual(Buffer.from(saved), Buffer.from(state)) ||
      !validTarget(projectId) || (resultId !== 'tab' && !/^[a-f0-9]{32}$/.test(resultId))) {
    return res.status(400).send('This Supabase connection request is invalid or expired. Return to Bump and connect again.');
  }
  res.setHeader('Set-Cookie', cookie.stringifySetCookie({ name: cookieName, value: '', path: '/api/integrations/supabase/callback', maxAge: 0, httpOnly: true, secure: !isLocalMode(), sameSite: 'lax' }));
  let status = 'error';
  try {
    const result = await supabaseBroker('complete', { state, code: typeof req.query.code === 'string' && !req.query.error ? req.query.code : undefined });
    if (result.connected && (projectId.startsWith('workspace-') ? result.workspaceId === projectId.slice(10) : result.projectId === projectId)) status = 'connected';
  } catch { /* Use the same safe destination for denied and failed exchanges. */ }
  return res.redirect(resultId === 'tab'
    ? `${appOrigin()}${returnPath(projectId, status)}`
    : `${appOrigin()}/api/integrations/supabase/callback/result?resultId=${resultId}&projectId=${projectId}&status=${status}`);
});
export default router;
