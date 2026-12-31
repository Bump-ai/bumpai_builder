import type { NextApiRequest, NextApiResponse } from 'next';
import { stringifySetCookie } from 'cookie';
import { isLocalMode } from '../../../../../server/local/config';
import {
  authenticateLocalUser, createLocalSession, getLocalIdentity,
  LOCAL_SESSION_COOKIE, LOCAL_SESSION_SECONDS, safeLocalReturnTo,
} from '../../../../../server/local/auth';

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!isLocalMode()) return res.status(404).end();
  const action = req.query.action;
  if (action === 'profile' && req.method === 'GET') {
    const user = getLocalIdentity(req);
    return user ? res.json(user) : res.status(401).json({ error: 'Not authenticated' });
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', action === 'profile' ? 'GET' : 'POST');
    return res.status(405).end();
  }
  // Browser mutations must originate from this UI. CLI smoke tests omit Origin.
  if (req.headers.origin) {
    try {
      if (new URL(req.headers.origin).host !== req.headers.host) return res.status(403).json({ error: 'Origin is not allowed' });
    } catch { return res.status(403).json({ error: 'Origin is not allowed' }); }
  }
  if (action === 'logout') {
    res.setHeader('Set-Cookie', stringifySetCookie({ name: LOCAL_SESSION_COOKIE, value: '', httpOnly: true, sameSite: 'lax', path: '/', maxAge: 0 }));
    return res.json({ success: true });
  }
  if (action !== 'login') return res.status(404).end();
  const user = authenticateLocalUser(req.body?.email, req.body?.password);
  if (!user) return res.status(401).json({ error: 'Invalid email or password' });
  res.setHeader('Set-Cookie', stringifySetCookie({ name: LOCAL_SESSION_COOKIE, value: createLocalSession(user),
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: LOCAL_SESSION_SECONDS,
  }));
  return res.json({ user, returnTo: safeLocalReturnTo(req.body?.returnTo) });
}
