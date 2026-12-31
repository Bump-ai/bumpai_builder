import { NextRequest, NextResponse } from 'next/server';
import {
  createLocalAccessToken,
  identityFromSessionCookie,
  LOCAL_SESSION_COOKIE,
  safeLocalReturnTo,
} from '../../server/local/auth';

async function getSession(req?: { headers: { cookie?: string } } | NextRequest) {
  let cookieHeader: string | null | undefined;
  // Next's proxy and application bundles can contain different NextRequest
  // constructors; use the Headers interface instead of instanceof across them.
  if (req && typeof (req.headers as Headers).get === 'function') cookieHeader = (req.headers as Headers).get('cookie');
  else if (req) cookieHeader = (req.headers as { cookie?: string }).cookie;
  else {
    const { cookies } = await import('next/headers');
    const token = (await cookies()).get(LOCAL_SESSION_COOKIE)?.value;
    cookieHeader = token ? `${LOCAL_SESSION_COOKIE}=${token}` : undefined;
  }
  const user = identityFromSessionCookie(cookieHeader);
  if (!user) return null;
  const access = createLocalAccessToken(user);
  return { user, tokenSet: { accessToken: access.token, expiresAt: access.expiresAt }, internal: { sid: user.sub, createdAt: 0 } };
}

export const localAuth = {
  getSession,
  async getAccessToken(req?: { headers: { cookie?: string } } | NextRequest) {
    const session = await getSession(req);
    if (!session) throw new Error('No active local session');
    return createLocalAccessToken(session.user);
  },
  async middleware(request: NextRequest) {
    const pathname = request.nextUrl.pathname;
    if (pathname === '/auth/login') {
      const url = new URL('/local-login', process.env.BUMP_LOCAL_APP_ORIGIN || request.url);
      url.searchParams.set('returnTo', safeLocalReturnTo(request.nextUrl.searchParams.get('returnTo')));
      return NextResponse.redirect(url);
    }
    if (pathname === '/auth/logout') {
      const response = NextResponse.redirect(new URL('/', process.env.BUMP_LOCAL_APP_ORIGIN || request.url));
      response.cookies.set(LOCAL_SESSION_COOKIE, '', { path: '/', maxAge: 0, httpOnly: true, sameSite: 'lax' });
      return response;
    }
    if (pathname === '/auth/profile') {
      const session = await getSession(request);
      return session ? NextResponse.json(session.user, { headers: { 'Cache-Control': 'private, no-store' } })
        : new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'private, no-store' } });
    }
    return NextResponse.next();
  },
};
