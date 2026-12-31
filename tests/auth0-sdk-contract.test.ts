import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Auth0Client } from "@auth0/nextjs-auth0/server";
import {
  AccessTokenError,
  AccessTokenErrorCode,
} from "@auth0/nextjs-auth0/errors";
import { NextRequest, NextResponse } from "next/server";
import jwt from "jsonwebtoken";
import { auth0JwksUri, normalizeAuth0Issuer } from "../server/auth0Config.js";
import {
  addPublishedAuthHandoff,
  validatePublishedReturnTo,
} from "../server/publishedAuth.js";

function responseCookies(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  return headers.getSetCookie?.() ?? [headers.get("set-cookie") ?? ""];
}

function cookiePair(setCookie: string, name?: string): string {
  const candidates = setCookie.split(/,(?=\s*[^;,=\s]+=[^;,]+)/);
  const selected = name
    ? candidates.find((candidate) => candidate.trim().startsWith(`${name}=`))
    : candidates[0];
  assert.ok(selected, `Expected ${name ?? "a"} cookie`);
  return selected.trim().split(";")[0]!;
}

test("installed Auth0 SDK completes login, callback, session, token, profile, and logout", async () => {
  const clientId = "test-client-id";
  const clientSecret = "test-client-secret";
  const audience = "https://bump-ai-api";
  const sessionSecret = "ab".repeat(32);
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const keyId = "test-signing-key";
  const jwk = publicKey.export({ format: "jwk" }) as JsonWebKey & {
    kid?: string;
    alg?: string;
    use?: string;
  };
  jwk.kid = keyId;
  jwk.alg = "RS256";
  jwk.use = "sig";

  const issuer = "https://tenant.test/";
  let expectedNonce = "";
  let tokenRequests = 0;
  const tokenExchange: { request: URLSearchParams | null } = { request: null };

  const customFetch: typeof fetch = async (input, init) => {
    const requestUrl = new URL(
      typeof input === "string" || input instanceof URL ? input : input.url,
    );
    const method =
      init?.method ??
      (typeof input === "string" || input instanceof URL ? "GET" : input.method);

    if (requestUrl.pathname === "/.well-known/openid-configuration") {
      return new Response(
        JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}authorize`,
          token_endpoint: `${issuer}oauth/token`,
          jwks_uri: `${issuer}.well-known/jwks.json`,
          end_session_endpoint: `${issuer}oidc/logout`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
          code_challenge_methods_supported: ["S256"],
          scopes_supported: ["openid", "profile", "email", "offline_access"],
        }),
        { headers: { "content-type": "application/json" } },
      );
    }
    if (requestUrl.pathname === "/.well-known/jwks.json") {
      return new Response(JSON.stringify({ keys: [jwk] }), {
        headers: { "content-type": "application/json" },
      });
    }
    if (requestUrl.pathname === "/oauth/token" && method === "POST") {
      tokenRequests += 1;
      let body = "";
      if (typeof init?.body === "string") body = init.body;
      else if (init?.body instanceof URLSearchParams) body = init.body.toString();
      else if (input instanceof Request) body = await input.clone().text();
      tokenExchange.request = new URLSearchParams(body);
      const now = Math.floor(Date.now() / 1000);
      const idToken = jwt.sign(
        {
          iss: issuer,
          aud: clientId,
          sub: "auth0|sdk-user",
          sid: "auth0-session-id",
          nonce: expectedNonce,
          name: "SDK User",
          email: "sdk-user@example.com",
          iat: now,
          exp: now + 3_600,
        },
        privateKey,
        { algorithm: "RS256", keyid: keyId },
      );
      const accessToken = jwt.sign(
        {
          iss: issuer,
          aud: audience,
          sub: "auth0|sdk-user",
          permissions: ["support:tickets:manage"],
          iat: now,
          exp: now + 3_600,
        },
        privateKey,
        { algorithm: "RS256", keyid: keyId },
      );
      return new Response(
        JSON.stringify({
          access_token: accessToken,
          id_token: idToken,
          refresh_token: "test-refresh-token",
          token_type: "Bearer",
          expires_in: 3_600,
          scope: "openid profile email offline_access",
        }),
        { headers: { "content-type": "application/json" } },
      );
    }
    return new Response("Not found", { status: 404 });
  };

  const client = new Auth0Client({
    domain: issuer,
    clientId,
    clientSecret,
    appBaseUrl: "http://app.test",
    secret: sessionSecret,
    customFetch,
    enableAccessTokenEndpoint: false,
    tokenRefreshBuffer: 60,
    noContentProfileResponseWhenUnauthenticated: true,
    authorizationParameters: {
      audience,
      scope: "openid profile email offline_access",
    },
    session: {
      rolling: true,
      inactivityDuration: 60 * 60 * 24 * 7,
      absoluteDuration: 60 * 60 * 24 * 30,
      cookie: { secure: false, sameSite: "lax" },
    },
  });

  const signedOutProfile = await client.middleware(
    new NextRequest("http://app.test/auth/profile"),
  );
  assert.equal(signedOutProfile.status, 204);

  const loginResponse = await client.middleware(
    new NextRequest(
      "http://app.test/auth/login?returnTo=%2Fadmin%2Fsupport&screen_hint=signup",
    ),
  );
  assert.equal(loginResponse.status, 307);
  const authorizationUrl = new URL(loginResponse.headers.get("location")!);
  assert.equal(authorizationUrl.origin, new URL(issuer).origin);
  assert.equal(authorizationUrl.pathname, "/authorize");
  assert.equal(authorizationUrl.searchParams.get("client_id"), clientId);
  assert.equal(
    authorizationUrl.searchParams.get("redirect_uri"),
    "http://app.test/auth/callback",
  );
  assert.equal(authorizationUrl.searchParams.get("audience"), audience);
  assert.equal(authorizationUrl.searchParams.get("screen_hint"), "signup");
  assert.match(authorizationUrl.searchParams.get("scope") ?? "", /\boffline_access\b/);
  assert.equal(authorizationUrl.searchParams.get("code_challenge_method"), "S256");
  expectedNonce = authorizationUrl.searchParams.get("nonce") ?? "";
  const state = authorizationUrl.searchParams.get("state") ?? "";
  assert.ok(expectedNonce);
  assert.ok(state);

  const transactionCookie = cookiePair(responseCookies(loginResponse)[0]!);
  const callbackResponse = await client.middleware(
    new NextRequest(
      `http://app.test/auth/callback?code=test-code&state=${encodeURIComponent(state)}`,
      { headers: { cookie: transactionCookie } },
    ),
  );
  assert.equal(callbackResponse.status, 307);
  assert.equal(callbackResponse.headers.get("location"), "http://app.test/admin/support");
  assert.equal(tokenRequests, 1);
  assert.ok(tokenExchange.request);
  assert.equal(tokenExchange.request.get("grant_type"), "authorization_code");
  assert.equal(tokenExchange.request.get("code"), "test-code");
  assert.ok(tokenExchange.request.get("code_verifier"));

  const callbackCookies = responseCookies(callbackResponse);
  const sessionSetCookie = callbackCookies.find((value) =>
    value.trim().startsWith("__session="),
  );
  assert.ok(sessionSetCookie);
  const sessionCookie = cookiePair(sessionSetCookie!, "__session");
  const sessionRequest = new NextRequest("http://app.test/dashboard", {
    headers: { cookie: sessionCookie },
  });

  const session = await client.getSession(sessionRequest);
  assert.ok(session);
  assert.equal(session.user.sub, "auth0|sdk-user");
  assert.equal(session.user.email, "sdk-user@example.com");

  const profileResponse = await client.middleware(
    new NextRequest("http://app.test/auth/profile", {
      headers: { cookie: sessionCookie },
    }),
  );
  assert.equal(profileResponse.status, 200);
  assert.equal((await profileResponse.json()).sub, "auth0|sdk-user");
  assert.match(profileResponse.headers.get("cache-control") ?? "", /no-store/);

  const rollingResponse = await client.middleware(sessionRequest);
  assert.ok(
    responseCookies(rollingResponse).some((value) =>
      value.startsWith("__session=") && /Max-Age=604800/i.test(value),
    ),
    "authenticated activity must roll the seven-day inactivity cookie",
  );

  const accessTokenResponse = NextResponse.next();
  const accessToken = await client.getAccessToken(
    sessionRequest,
    accessTokenResponse,
  );
  assert.match(accessToken.token, /^[^.]+\.[^.]+\.[^.]+$/);
  assert.equal(tokenRequests, 1, "a valid access token must not be force-refreshed");

  const disabledBuiltInTokenRoute = await client.middleware(
    new NextRequest("http://app.test/auth/access-token", {
      headers: { cookie: sessionCookie },
    }),
  );
  assert.equal(disabledBuiltInTokenRoute.headers.get("x-middleware-next"), "1");

  const logoutReturnTo = "http://app.test/admin/login";
  const logoutResponse = await client.middleware(
    new NextRequest(
      `http://app.test/auth/logout?returnTo=${encodeURIComponent(logoutReturnTo)}`,
      { headers: { cookie: sessionCookie } },
    ),
  );
  assert.equal(logoutResponse.status, 307);
  const logoutUrl = new URL(logoutResponse.headers.get("location")!);
  assert.equal(logoutUrl.pathname, "/oidc/logout");
  assert.equal(logoutUrl.searchParams.get("post_logout_redirect_uri"), logoutReturnTo);
});

test("Auth0 middleware coverage and heartbeat keep active sessions rolling", () => {
  const proxySource = readFileSync(new URL("../src/proxy.ts", import.meta.url), "utf8");
  const heartbeatSource = readFileSync(
    new URL("../src/components/auth/auth-session-keep-alive.tsx", import.meta.url),
    "utf8",
  );
  const heartbeatRouteSource = readFileSync(
    new URL("../src/pages/api/auth/heartbeat.ts", import.meta.url),
    "utf8",
  );
  const providersSource = readFileSync(
    new URL("../src/providers/app-providers.tsx", import.meta.url),
    "utf8",
  );

  assert.doesNotMatch(proxySource, /robots\.txt\|api\/auth/);
  assert.doesNotMatch(proxySource, /robots\.txt\|\.\*\\\\\.js/);
  assert.match(heartbeatSource, /\/api\/auth\/heartbeat\?t=/);
  assert.match(heartbeatSource, /SESSION_HEARTBEAT_INTERVAL_MS = 10 \* 60 \* 1000/);
  assert.match(heartbeatRouteSource, /status\(204\)\.end\(\)/);
  assert.match(providersSource, /<AuthSessionKeepAlive \/>/);
});

test("the homepage redirects signed-in visits except when opened explicitly from the account menu", () => {
  const landingSource = readFileSync(
    new URL("../src/app/(public)/page.tsx", import.meta.url),
    "utf8",
  );
  const accountMenuSource = readFileSync(
    new URL("../src/components/layout/user-profile.tsx", import.meta.url),
    "utf8",
  );
  assert.match(landingSource, /await auth0\.getSession\(\)/);
  assert.match(landingSource, /if \(session && homepage !== "1"\) redirect\("\/dashboard"\)/);
  assert.match(landingSource, /<LandingExperience signedIn=\{Boolean\(session\)\} \/>/);
  assert.match(accountMenuSource, /<Link href="\/\?homepage=1" prefetch=\{false\}><House \/> Homepage<\/Link>/);
});

test("the welcome sign-in page sends returning users to the dashboard", () => {
  const welcomeSource = readFileSync(
    new URL("../src/app/welcome/page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(welcomeSource, /await auth0\.getSession\(\)/);
  assert.match(welcomeSource, /if \(session\) redirect\("\/dashboard"\)/);
});

interface MockApiResponse {
  statusCode: number;
  headers: Map<string, string>;
  payload: unknown;
  setHeader(name: string, value: string): void;
  status(code: number): MockApiResponse;
  json(value: unknown): MockApiResponse;
}

function mockApiResponse(): MockApiResponse {
  return {
    statusCode: 200,
    headers: new Map(),
    payload: undefined,
    setHeader(name, value) {
      this.headers.set(name.toLowerCase(), value);
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(value) {
      this.payload = value;
      return this;
    },
  };
}

test("custom token endpoint uses the SDK 4.23 cached-token contract", async () => {
  const previousEnvironment = {
    AUTH0_ISSUER_BASE_URL: process.env.AUTH0_ISSUER_BASE_URL,
    AUTH0_CLIENT_ID: process.env.AUTH0_CLIENT_ID,
    AUTH0_CLIENT_SECRET: process.env.AUTH0_CLIENT_SECRET,
    AUTH0_BASE_URL: process.env.AUTH0_BASE_URL,
    AUTH0_SECRET: process.env.AUTH0_SECRET,
    AUTH0_AUDIENCE: process.env.AUTH0_AUDIENCE,
  };
  process.env.AUTH0_ISSUER_BASE_URL = "https://tenant.us.auth0.com/";
  process.env.AUTH0_CLIENT_ID = "test-client";
  process.env.AUTH0_CLIENT_SECRET = "test-secret";
  process.env.AUTH0_BASE_URL = "http://app.test";
  process.env.AUTH0_SECRET = "cd".repeat(32);
  process.env.AUTH0_AUDIENCE = "https://bump-ai-api";
  const [{ auth0 }, { default: tokenHandler }] = await Promise.all([
    import("../src/lib/auth0.js"),
    import("../src/pages/api/auth/token.js"),
  ]);
  const sdk = auth0 as any;
  const originalGetSession = sdk.getSession;
  const originalGetAccessToken = sdk.getAccessToken;
  const calls: unknown[][] = [];

  sdk.getSession = async () => ({
    user: { sub: "auth0|token-user", email: "token@example.com" },
  });
  sdk.getAccessToken = async (...args: unknown[]) => {
    calls.push(args);
    return { token: "valid-access-token", expiresAt: 2_000_000_000 };
  };

  try {
    const req = { method: "GET" } as any;
    const res = mockApiResponse();
    await tokenHandler(req, res as any);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.payload, {
      token: "valid-access-token",
      expiresAt: 2_000_000_000,
      user: {
        sub: "auth0|token-user",
        email: "token@example.com",
        name: undefined,
      },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.length, 2, "getAccessToken must not receive refresh options");
    assert.equal(res.headers.get("cache-control"), "private, no-store");

    const previousIssuerToken = jwt.sign({ iss: "https://previous-tenant.us.auth0.com/" }, "fixture-key");
    sdk.getAccessToken = async () => ({ token: previousIssuerToken, expiresAt: 2_000_000_000 });
    const previousIssuerResponse = mockApiResponse();
    await tokenHandler(req, previousIssuerResponse as any);
    assert.equal(previousIssuerResponse.statusCode, 401);
    assert.deepEqual(previousIssuerResponse.payload, {
      error: "Session needs to be refreshed",
      message: "Please log in again",
      clearSession: true,
    });

    const activeIssuerToken = jwt.sign({ iss: "https://tenant.us.auth0.com/" }, "fixture-key");
    sdk.getAccessToken = async () => ({ token: activeIssuerToken, expiresAt: 2_000_000_000 });
    const activeIssuerResponse = mockApiResponse();
    await tokenHandler(req, activeIssuerResponse as any);
    assert.equal(activeIssuerResponse.statusCode, 200);

    const methodResponse = mockApiResponse();
    await tokenHandler({ method: "POST" } as any, methodResponse as any);
    assert.equal(methodResponse.statusCode, 405);
    assert.equal(methodResponse.headers.get("allow"), "GET");

    sdk.getAccessToken = async () => {
      throw new AccessTokenError(
        AccessTokenErrorCode.MISSING_REFRESH_TOKEN,
        "internal refresh details",
      );
    };
    const expiredResponse = mockApiResponse();
    await tokenHandler(req, expiredResponse as any);
    assert.equal(expiredResponse.statusCode, 401);
    assert.equal((expiredResponse.payload as any).code, "TOKEN_EXPIRED");
    assert.equal(
      JSON.stringify(expiredResponse.payload).includes("internal refresh details"),
      false,
    );
  } finally {
    sdk.getSession = originalGetSession;
    sdk.getAccessToken = originalGetAccessToken;
    for (const [name, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("opening the account menu cannot send a speculative request through Auth0 logout", async (t) => {
  const { auth0 } = await import("../src/lib/auth0.js");
  const { proxy } = await import("../src/proxy.js");
  const middleware = t.mock.method(auth0, "middleware", async () =>
    NextResponse.redirect("https://tenant.test/oidc/logout"),
  );
  const origin = "https://app.test";
  const speculativeRequests: NextRequest[] = [
    new NextRequest(`${origin}/auth/logout`, { headers: { "Sec-Fetch-Mode": "cors" } }),
    new NextRequest(`${origin}/auth/logout?_rsc=fixture`),
    new NextRequest(`${origin}/auth/logout`, { headers: { RSC: "1" } }),
    new NextRequest(`${origin}/auth/logout`, { headers: { "Next-Router-Prefetch": "1" } }),
    new NextRequest(`${origin}/auth/logout`, { headers: { "Next-Router-Segment-Prefetch": "/_tree" } }),
    new NextRequest(`${origin}/auth/logout`, { headers: { "Sec-Purpose": "prefetch;prerender" } }),
    new NextRequest(`${origin}/auth/logout`, { headers: { Purpose: "prefetch" } }),
  ];
  for (const request of speculativeRequests) {
    const response = await proxy(request);
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.has("set-cookie"), false);
    assert.equal(response.headers.has("location"), false);
  }
  assert.equal(middleware.mock.callCount(), 0, "prefetch must never call Auth0");

  const response = await proxy(new NextRequest(`${origin}/auth/logout`, {
    headers: { "Sec-Fetch-Mode": "navigate" },
  }));
  assert.equal(response.status, 307);
  assert.equal(middleware.mock.callCount(), 1, "explicit logout must still call Auth0");

  const menu = readFileSync(new URL("../src/components/layout/user-profile.tsx", import.meta.url), "utf8");
  assert.match(menu, /<a href=\{USER_MENU_SIGN_OUT\.href\}>/);
});

test("Auth0 issuer normalization keeps HTTP and WebSocket verification aligned", () => {
  assert.equal(
    normalizeAuth0Issuer("https://tenant.us.auth0.com"),
    "https://tenant.us.auth0.com/",
  );
  assert.equal(
    normalizeAuth0Issuer("https://tenant.us.auth0.com/"),
    "https://tenant.us.auth0.com/",
  );
  assert.equal(
    auth0JwksUri("https://tenant.us.auth0.com"),
    "https://tenant.us.auth0.com/.well-known/jwks.json",
  );
});

test("published auth only redirects back to the authorized project host", () => {
  const environment = process.env as Record<string, string | undefined>;
  const previousEnvironment = {
    NODE_ENV: environment.NODE_ENV,
    PREVIEW_DOMAIN: environment.PREVIEW_DOMAIN,
  };
  environment.NODE_ENV = "production";
  environment.PREVIEW_DOMAIN = "sites.example.com";

  try {
    const project = {
      publishedUrl: "https://my-project.sites.example.com",
      publishedSubdomain: "my-project",
      customDomain: "www.customer.example",
    };

    const published = validatePublishedReturnTo(
      "https://my-project.sites.example.com/dashboard?tab=one",
      project,
    );
    const custom = validatePublishedReturnTo("https://www.customer.example/", project);

    assert.equal(published?.hostname, "my-project.sites.example.com");
    assert.equal(custom?.hostname, "www.customer.example");
    assert.equal(validatePublishedReturnTo("https://evil.example/", project), null);
    assert.equal(validatePublishedReturnTo("javascript:alert(1)", project), null);
    assert.equal(validatePublishedReturnTo("http://my-project.sites.example.com/", project), null);

    const handoff = new URL(addPublishedAuthHandoff(published!, "signed-token"));
    assert.equal(handoff.searchParams.get("__bumpai_auth"), "signed-token");
    assert.equal(handoff.searchParams.get("tab"), "one");
  } finally {
    for (const [name, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete environment[name];
      else environment[name] = value;
    }
  }
});
