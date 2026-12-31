import { analyticsScriptPath, analyticsEventPath, analyticsScriptTag, analyticsScript } from '../../../server/services/publishedAnalyticsTracker.mjs';

const PRIVATE_CACHE = 'private, no-store, no-cache, must-revalidate, max-age=0';
const STATIC_EXTENSIONS = /\.(js|css|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|webp|avif|map|webmanifest)$/i;
const PROJECT_ID = /^[a-f\d]{24}$/i;

const MATRIX = Object.freeze({
  dev: {
    main: 'devbuilder.example.com',
    static: 'devsites.example.com',
    live: 'devrunner.example.com',
    bucket: 'bumpai-published-dev-your-cloud-project'
  },
  prod: {
    main: 'builder.example.com',
    static: 'sites.example.com',
    live: 'runner.example.com',
    bucket: 'bumpai-published-prod-your-cloud-project'
  }
});

export default {
  async fetch(request, env) {
    const requestId = crypto.randomUUID();
    const config = validateBindings(env);
    if (!config) return unavailable(requestId);

    const url = new URL(request.url);
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    const analyticsEvent = request.method === 'POST' && url.pathname === analyticsEventPath;
    if (!analyticsEvent && !['GET', 'HEAD'].includes(request.method)) {
      return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }

    try {
      if (analyticsEvent && (hostname === config.staticDomain || hostname === `www.${config.staticDomain}`)) return notFound(requestId);
      if (hostname === `www.${config.staticDomain}`) {
        url.hostname = config.staticDomain;
        return Response.redirect(url.toString(), 308);
      }
      if (hostname === config.staticDomain) {
        return handleApex(request, url, config, requestId);
      }

      const previewMatch = hostname.match(new RegExp(`^proj-([a-f\\d]{24})(?:-([a-f\\d]{32}))?\\.${escapeRegExp(config.staticDomain)}$`, 'i'));
      if (previewMatch) return analyticsEvent ? notFound(requestId) : handlePreview(request, previewMatch[1], url, config, requestId, previewMatch[2]);

      if (hostname.endsWith(`.${config.staticDomain}`)) {
        const subdomain = hostname.slice(0, -(config.staticDomain.length + 1));
        if (!/^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])?$/.test(subdomain) || reservedSubdomain(subdomain)) {
          return notFound(requestId);
        }
        const projectId = await lookupProjectBySubdomain(subdomain, config, requestId);
        return projectId ? await handlePublished(request, projectId, url, config, requestId) : notFound(requestId);
      }

      if (isBumpOwnedHostname(hostname)) return notFound(requestId);
      const rawMapping = await config.domains.get(hostname);
      if (!rawMapping) return notFound(requestId);
      let mapping;
      try { mapping = JSON.parse(rawMapping); } catch { return notFound(requestId); }
      if (mapping?.environment !== config.environment || !PROJECT_ID.test(mapping?.projectId || '')) return notFound(requestId);
      return await handlePublished(request, mapping.projectId, url, config, requestId);
    } catch {
      return unavailable(requestId);
    }
  }
};

export function validateBindings(env) {
  const expected = MATRIX[env.ENVIRONMENT];
  if (!expected || env.STATIC_DOMAIN !== expected.static || env.LIVE_RUNNER_DOMAIN !== expected.live ||
      env.EXPRESS_HOST !== expected.main || env.EXPRESS_ORIGIN !== `https://${expected.main}` ||
      env.PUBLISHED_BUCKET !== expected.bucket || env.STATIC_APEX_PREFIX !== 'platform-root/' ||
      typeof env.PUBLISHED_SITE_SECRET !== 'string' || env.PUBLISHED_SITE_SECRET.length < 32 ||
      typeof env.WORKER_ORIGIN_SIGNING_KEY !== 'string' || env.WORKER_ORIGIN_SIGNING_KEY.length < 32 ||
      !env.BUMPAI_DOMAINS || typeof env.BUMPAI_DOMAINS.get !== 'function') return null;
  return {
    environment: env.ENVIRONMENT,
    staticDomain: env.STATIC_DOMAIN,
    liveRunnerDomain: env.LIVE_RUNNER_DOMAIN,
    expressOrigin: env.EXPRESS_ORIGIN,
    expressHost: env.EXPRESS_HOST,
    publishedBucket: env.PUBLISHED_BUCKET,
    staticApexPrefix: env.STATIC_APEX_PREFIX,
    publishedSecret: env.PUBLISHED_SITE_SECRET,
    originSigningKey: env.WORKER_ORIGIN_SIGNING_KEY,
    domains: env.BUMPAI_DOMAINS
  };
}

async function handleApex(request, url, config, requestId) {
  const objectPath = normalizeObjectPath(url.pathname);
  if (!objectPath) return new Response('Bad Request', { status: 400 });
  return serveSignedObject(request, { endpoint: '/api/internal/published-apex-object', objectPath }, config, requestId, false);
}

async function handlePreview(request, projectId, url, config, requestId, previewId) {
  const token = url.searchParams.get('token') || '';
  const cookies = request.headers.get('cookie') || '';
  // A top-level authentication test starts with a preview token.
  // Its host-only marker permits provider callbacks and reloads; Main still
  // validates the preview credential and project access on every request.
  const authTestSession = getCookieValue(cookies, `bump_auth_preview_${projectId}`) === '1'
    && Boolean(getCookieValue(cookies, `preview_token_${projectId}`));
  if (request.headers.get('Sec-Fetch-Dest') === 'document' && !token && !authTestSession) {
    return privateResponse('Preview token required', 401, requestId);
  }
  const upstream = new URL(`/api/projects/${projectId}/preview${url.pathname}`, config.expressOrigin);
  if (previewId) upstream.searchParams.set('previewId', previewId);
  if (token) upstream.searchParams.set('token', token);
  if (token && url.searchParams.get('bump_auth_test') === '1') upstream.searchParams.set('bump_auth_test', '1');
  const headers = new Headers();
  for (const name of ['accept', 'accept-encoding', 'cookie', 'if-none-match', 'sec-fetch-dest', 'sec-fetch-mode', 'user-agent']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set('host', config.expressHost);
  headers.set('x-bump-worker-environment', config.environment);
  headers.set('x-request-id', requestId);

  const response = await fetchPreviewWithRetry(upstream.toString(), request.method, headers);
  return processResponse(response, {
    cacheControl: PRIVATE_CACHE,
    requestId,
    frameAncestors: `https://${config.expressHost}`,
    privateResponse: true
  });
}

async function fetchPreviewWithRetry(url, method, headers) {
  const retryable = new Set([500, 502, 503, 504]);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const response = await fetch(url, {
      method,
      headers,
      redirect: 'manual',
      cf: { cacheTtl: 0, cacheEverything: false }
    });
    if (!retryable.has(response.status) || attempt === 3) return response;
    await response.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, 150 * (2 ** (attempt - 1))));
  }
  throw new Error('Preview retry budget exhausted');
}

async function handlePublished(request, projectId, url, config, requestId) {
  if (request.method === 'POST') return handleAnalyticsEvent(request, projectId, url, config, requestId);
  const visibility = await originJson('/api/internal/published-access', { projectId }, config, requestId);
  if (!visibility || !visibility.visibility) return unavailable(requestId);

  if (visibility.visibility !== 'public') {
    const hasHandoff = url.searchParams.has('__bumpai_auth');
    const handoff = url.searchParams.get('__bumpai_auth');
    const clean = new URL(url);
    clean.searchParams.delete('__bumpai_auth');
    if (handoff) {
      const payload = await validateJwt(handoff, config.publishedSecret, {
        projectId, purpose: 'published-auth-handoff', visibility: visibility.visibility
      });
      if (payload) {
        const now = Math.floor(Date.now() / 1000);
        const session = await signJwt({
          sub: payload.sub,
          projectId,
          visibility: visibility.visibility,
          purpose: 'published-auth-session',
          iat: now,
          exp: now + 86400
        }, config.publishedSecret);
        return publishedAuthResponse(null, 302, requestId, {
          Location: clean.toString(),
          'Set-Cookie': `bumpai_published_auth=${session}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=86400`
        });
      }
    }

    const cookie = getCookieValue(request.headers.get('cookie') || '', 'bumpai_published_auth');
    const authorized = cookie && await validateJwt(cookie, config.publishedSecret, {
      projectId, purpose: 'published-auth-session', visibility: visibility.visibility
    });
    if (authorized && hasHandoff) {
      return publishedAuthResponse(null, 302, requestId, { Location: clean.toString() });
    }
    if (!authorized) {
      const auth = new URL('/api/published-auth', config.expressOrigin);
      auth.searchParams.set('projectId', projectId);
      auth.searchParams.set('returnTo', clean.toString());
      // An automatic retry after a rejected handoff can bounce forever when
      // Main and this Worker disagree. Stop here and offer a credential-free
      // retry destination instead of reflecting the rejected token.
      if (hasHandoff) return rejectedPublishedHandoff(request, auth, requestId);
      return publishedAuthResponse(null, 302, requestId, { Location: auth.toString() });
    }
  }

  const track = visibility.visibility === 'public' && visibility.analyticsEnabled !== false;
  if (url.pathname === analyticsScriptPath && track) {
    return new Response(request.method === 'HEAD' ? null : analyticsScript, {
      headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' }
    });
  }
  const objectPath = normalizeObjectPath(url.pathname);
  if (!objectPath) return new Response('Bad Request', { status: 400 });
  const response = await serveSignedObject(
    request,
    { endpoint: '/api/internal/published-object', projectId, objectPath },
    config,
    requestId,
    visibility.visibility !== 'public'
  );
  if (request.method !== 'GET' || !track || !response.ok ||
      !response.headers.get('Content-Type')?.startsWith('text/html')) return response;
  const headers = new Headers(response.headers);
  for (const name of ['Content-Length', 'ETag', 'Content-MD5', 'Content-Encoding']) headers.delete(name);
  return new HTMLRewriter().on('head', {
    element(head) { head.prepend(analyticsScriptTag, { html: true }); }
  }).transform(new Response(response.body, { status: response.status, headers }));
}

async function handleAnalyticsEvent(request, projectId, url, config, requestId) {
  const reply = (status) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
  if (request.headers.get('Origin') !== url.origin || request.headers.get('Sec-Fetch-Site') !== 'same-origin') return reply(403);
  if (request.headers.get('Sec-GPC') === '1' || request.headers.get('DNT') === '1') return reply(204);
  if (!request.headers.get('Content-Type')?.startsWith('text/plain') || !request.body) return reply(415);
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let payload = '';
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1024) { await reader.cancel(); return reply(413); }
    payload += decoder.decode(value, { stream: true });
  }
  let view;
  try { view = JSON.parse(payload + decoder.decode()); } catch { return reply(400); }
  const body = JSON.stringify({
    view, agent: (request.headers.get('User-Agent') || '').slice(0, 384),
    country: request.cf?.country || ''
  });
  const result = await originJson('/api/internal/published-analytics', { projectId }, config, requestId, true, body);
  return reply(result?.status || 503);
}

function publishedAuthResponse(body, status, requestId, extraHeaders = {}) {
  const response = privateResponse(body, status, requestId);
  response.headers.set('Referrer-Policy', 'no-referrer');
  for (const [name, value] of Object.entries(extraHeaders)) response.headers.set(name, value);
  return response;
}

function rejectedPublishedHandoff(request, retryUrl, requestId) {
  const retryHref = retryUrl.toString().replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign-in could not be completed</title>
<style>:root{color-scheme:light dark}body{font:1rem/1.6 system-ui,sans-serif;margin:0;padding:2rem}main{max-width:32rem;margin:10vh auto}h1{font-size:1.5rem;line-height:1.3}a{display:inline-block;padding:.5rem 0}</style>
</head>
<body><main>
<h1>Sign-in could not be completed</h1>
<p>This sign-in link has expired or could not be verified. Try signing in again to open this app.</p>
<a href="${retryHref}">Try signing in again</a>
</main></body>
</html>`;
  return publishedAuthResponse(request.method === 'HEAD' ? null : body, 401, requestId, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
  });
}

async function serveSignedObject(request, objectRequest, config, requestId, restricted) {
  let descriptor = await originJson(objectRequest.endpoint, {
    ...(objectRequest.projectId ? { projectId: objectRequest.projectId } : {}),
    objectPath: objectRequest.objectPath
  }, config, requestId, true);

  if (descriptor?.status === 404 && !STATIC_EXTENSIONS.test(objectRequest.objectPath)) {
    descriptor = await originJson(objectRequest.endpoint, {
      ...(objectRequest.projectId ? { projectId: objectRequest.projectId } : {}),
      objectPath: 'index.html'
    }, config, requestId, true);
  }
  if (!descriptor || descriptor.status === 404 || !descriptor.url) return notFound(requestId);

  // Cloudflare Workers support `manual`/`follow`, not `error`. Manual keeps
  // signed-object fetches fail-closed: a redirect is treated as an upstream
  // failure below instead of being followed to an untrusted location.
  const upstream = await fetch(descriptor.url, { method: 'GET', redirect: 'manual' });
  if (!upstream.ok) return upstream.status === 404 ? notFound(requestId) : unavailable(requestId);
  return processResponse(upstream, {
    cacheControl: restricted ? PRIVATE_CACHE : descriptor.cacheControl,
    contentType: descriptor.contentType,
    requestId,
    frameAncestors: restricted ? `'self'` : null,
    privateResponse: restricted,
    head: request.method === 'HEAD'
  });
}

async function lookupProjectBySubdomain(subdomain, config, requestId) {
  const result = await originJson('/api/internal/subdomain-lookup', { subdomain }, config, requestId, true);
  return result?.status === 404 ? null : (PROJECT_ID.test(result?.projectId || '') ? result.projectId : null);
}

async function originJson(path, query, config, requestId, includeStatus = false, body) {
  const url = new URL(path, config.expressOrigin);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
  url.searchParams.sort();
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(24)));
  const method = body === undefined ? 'GET' : 'POST';
  const contentHash = await sha256Hex(body || '');
  const canonical = [
    method,
    url.pathname,
    canonicalQuery(url.searchParams),
    contentHash,
    timestamp,
    nonce,
    config.environment
  ].join('\n');
  const signature = await hmacBase64Url(config.originSigningKey, canonical);
  const response = await fetch(url.toString(), { method, body, redirect: 'manual', headers: {
    accept: 'application/json',
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    'x-bump-environment': config.environment,
    'x-bump-timestamp': timestamp,
    'x-bump-nonce': nonce,
    'x-bump-signature': signature,
    'x-bump-content-sha256': contentHash,
    'x-request-id': requestId
  } });
  if (includeStatus && [204, 404, 429].includes(response.status)) return { status: response.status };
  if (!response.ok) return null;
  const data = await response.json();
  return includeStatus ? { ...data, status: response.status } : data;
}

function normalizeObjectPath(pathname) {
  if (pathname.length > 2048 || /%2f|%5c|%00/i.test(pathname)) return null;
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  if (/[\u0000-\u001f\u007f\\]/.test(decoded) || /%[0-9a-f]{2}/i.test(decoded)) return null;
  const parts = decoded.split('/').filter(Boolean);
  if (parts.some((part) => part === '.' || part === '..')) return null;
  return parts.length ? parts.join('/') : 'index.html';
}

function processResponse(response, options) {
  const headers = new Headers(response.headers);
  for (const header of [...headers.keys()]) {
    if (header.startsWith('x-goog-') || header === 'server' || header === 'x-powered-by') headers.delete(header);
  }
  headers.set('Cache-Control', options.cacheControl || 'public, max-age=300');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  headers.set('X-Request-ID', options.requestId);
  if (options.contentType) headers.set('Content-Type', options.contentType);
  if (options.frameAncestors) headers.set('Content-Security-Policy', `frame-ancestors ${options.frameAncestors}`);
  if (options.privateResponse) {
    headers.set('CDN-Cache-Control', 'no-store');
    headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
    headers.set('Vary', appendVary(headers.get('Vary'), 'Authorization', 'Cookie'));
    headers.delete('Access-Control-Allow-Origin');
  }
  headers.delete('X-Frame-Options');
  headers.delete('X-XSS-Protection');
  return new Response(options.head ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function privateResponse(body, status, requestId) {
  return new Response(body, { status, headers: {
    'Cache-Control': PRIVATE_CACHE,
    'CDN-Cache-Control': 'no-store',
    'Cloudflare-CDN-Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Request-ID': requestId
  } });
}

function unavailable(requestId) {
  return new Response('Service Unavailable', { status: 503, headers: { 'Cache-Control': 'no-store', 'X-Request-ID': requestId } });
}

function notFound(requestId) {
  return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Request-ID': requestId } });
}

function reservedSubdomain(value) {
  return ['www', 'router', 'app', 'admin', 'customers', 'proxy-fallback'].includes(value) ||
    value.startsWith('proj-') || value.startsWith('pw-');
}

function isBumpOwnedHostname(hostname) {
  return Object.values(MATRIX).some((entry) => hostname === entry.main || hostname.endsWith(`.${entry.main}`) ||
    hostname === entry.static || hostname.endsWith(`.${entry.static}`) || hostname === entry.live || hostname.endsWith(`.${entry.live}`));
}

function canonicalQuery(params) {
  return [...params.entries()]
    .sort(([ak, av], [bk, bv]) => ak.localeCompare(bk) || av.localeCompare(bv))
    .map(([key, value]) => `${rfc3986(key)}=${rfc3986(value)}`)
    .join('&');
}

function rfc3986(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function hmacBase64Url(secret, value) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value))));
}

export async function validateJwt(token, secret, expected = {}) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, signatureB64] = parts;
    const header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(headerB64)));
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payloadB64)));
    const now = Math.floor(Date.now() / 1000);
    if (header.alg !== 'HS256' || header.typ !== 'JWT' || typeof payload.exp !== 'number' || payload.exp <= now ||
        typeof payload.iat !== 'number' || payload.iat > now + 60 || !payload.sub ||
        (expected.projectId && String(payload.projectId) !== String(expected.projectId)) ||
        (expected.purpose && payload.purpose !== expected.purpose) ||
        (expected.visibility && payload.visibility !== expected.visibility)) return null;
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const valid = await crypto.subtle.verify('HMAC', key, base64UrlToBytes(signatureB64), new TextEncoder().encode(`${headerB64}.${payloadB64}`));
    return valid ? payload : null;
  } catch { return null; }
}

export async function signJwt(payload, secret) {
  const encoder = new TextEncoder();
  const header = bytesToBase64Url(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const message = `${header}.${body}`;
  return `${message}.${await hmacBase64Url(secret, message)}`;
}

function base64UrlToBytes(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(base64);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function bytesToBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function getCookieValue(cookie, name) {
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${escapeRegExp(name)}=([^;]+)`));
  return match ? match[1] : null;
}

function appendVary(current, ...values) {
  const entries = new Set((current || '').split(',').map((value) => value.trim()).filter(Boolean));
  values.forEach((value) => entries.add(value));
  return [...entries].join(', ');
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
