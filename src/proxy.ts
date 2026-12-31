import { type NextRequest, NextResponse } from "next/server";
import { auth0 } from "@/lib/auth0";

export async function proxy(request: NextRequest) {
  // Next's router can fetch a visible link before it is clicked. Auth0 handles
  // GET /auth/logout as an action, so only let real navigation reach it.
  // Next can strip its own prefetch markers before Proxy runs. Browser Fetch
  // Metadata still distinguishes an anchor navigation from a router fetch.
  const fetchMode = request.headers.get("sec-fetch-mode");
  if (
    request.nextUrl.pathname === "/auth/logout" &&
    ((fetchMode !== null && fetchMode !== "navigate") ||
      request.headers.has("rsc") ||
      request.headers.has("next-router-prefetch") ||
      request.headers.has("next-router-segment-prefetch") ||
      request.nextUrl.searchParams.has("_rsc") ||
      /\bprefetch\b/i.test(request.headers.get("sec-purpose") ?? "") ||
      /\bprefetch\b/i.test(request.headers.get("purpose") ?? ""))
  ) {
    return new NextResponse(null, {
      status: 204,
      headers: { "Cache-Control": "private, no-store" },
    });
  }

  if (process.env.BUMP_LOCAL_MODE === 'true' &&
      ['localhost', '127.0.0.1'].includes((request.headers.get('host') || '').split(':')[0]) &&
      !request.nextUrl.pathname.startsWith('/api/') &&
      request.headers.get('accept')?.includes('text/html')) {
    const canonical = new URL(process.env.BUMP_LOCAL_APP_ORIGIN!);
    canonical.pathname = request.nextUrl.pathname;
    canonical.search = request.nextUrl.search;
    return NextResponse.redirect(canonical);
  }
  // Express still validates the bearer token. Bypassing Auth0 here avoids
  // middleware transformations that can corrupt multipart upload boundaries.
  if (request.nextUrl.pathname.startsWith("/api/uploads")) {
    return NextResponse.next();
  }

  return auth0.middleware(request);
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt|.*\\.env|.*\\.php).*)",
  ],
};
