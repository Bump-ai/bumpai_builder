import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";
import jwt from "jsonwebtoken";
import workerModule, { signJwt, validateBindings } from "../../cloudflare/published-router/src/worker.js";

const secret = "published-test-secret-that-is-long-enough";
const projectId = "507f1f77bcf86cd799439011";
const worker = workerModule.default ?? workerModule;

test("swapped static domains retain environment fences and reject DEV mappings in production", async () => {
  const dev = workerEnvironment();
  const prod = {
    ...dev,
    ENVIRONMENT: "prod",
    STATIC_DOMAIN: "sites.example.com",
    LIVE_RUNNER_DOMAIN: "runner.example.com",
    EXPRESS_ORIGIN: "https://builder.example.com",
    EXPRESS_HOST: "builder.example.com",
    PUBLISHED_BUCKET: "bumpai-published-prod-your-cloud-project",
  };
  assert.equal(validateBindings(dev)?.staticDomain, "devsites.example.com");
  assert.equal(validateBindings(prod)?.staticDomain, "sites.example.com");
  assert.equal(validateBindings({ ...dev, STATIC_DOMAIN: "sites.example.com" }), null);
  assert.equal(validateBindings({ ...prod, STATIC_DOMAIN: "devsites.example.com" }), null);
  assert.equal((await worker.fetch(new Request("https://site.customer.test/"), prod, {})).status, 404);
});

function workerEnvironment() {
  return {
    ENVIRONMENT: "dev",
    STATIC_DOMAIN: "devsites.example.com",
    LIVE_RUNNER_DOMAIN: "devrunner.example.com",
    EXPRESS_ORIGIN: "https://devbuilder.example.com",
    EXPRESS_HOST: "devbuilder.example.com",
    PUBLISHED_BUCKET: "bumpai-published-dev-your-cloud-project",
    STATIC_APEX_PREFIX: "platform-root/",
    PUBLISHED_SITE_SECRET: secret,
    WORKER_ORIGIN_SIGNING_KEY: "worker-origin-signing-test-key-long-enough",
    BUMPAI_DOMAINS: {
      async get(hostname) {
        return hostname === "site.customer.test"
          ? JSON.stringify({ environment: "dev", projectId })
          : null;
      },
    },
  };
}

function mockPublishedFetch(visibility = "workspace") {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.pathname === "/api/internal/published-access") {
      return Response.json({ visibility });
    }
    if (url.pathname === "/api/internal/published-object") {
      return Response.json({
        url: "https://storage.googleapis.com/private-bucket/signed-object?signature=test",
        contentType: "text/html",
        cacheControl: "public, max-age=300",
      });
    }
    if (url.hostname === "storage.googleapis.com") {
      return new Response("<html><head></head><body>authorized</body></html>", {
        headers: { "content-type": "text/html" },
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  return () => {
    globalThis.fetch = originalFetch;
  };
}

test("private preview rejects a bare top-level browser navigation", async () => {
  const originalFetch = globalThis.fetch;
  let upstreamCalled = false;
  globalThis.fetch = async () => {
    upstreamCalled = true;
    return new Response("<html>should not be served</html>");
  };

  try {
    const response = await worker.fetch(
      new Request(`https://proj-${projectId}.devsites.example.com/`, {
        headers: {
          cookie: `preview_token_${projectId}=previous-session-token`,
          "sec-fetch-dest": "document",
        },
      }),
      workerEnvironment(),
      {},
    );

    assert.equal(response.status, 401);
    assert.equal(upstreamCalled, false);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(response.headers.get("cloudflare-cdn-cache-control"), "no-store");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("private preview forwards a JWT and forces every response to no-store", async () => {
  const originalFetch = globalThis.fetch;
  let upstreamUrl = "";
  globalThis.fetch = async (input) => {
    upstreamUrl = typeof input === "string" ? input : input.url;
    return new Response("<html>private preview</html>", {
      headers: {
        "cache-control": "public, max-age=31536000, immutable",
        "access-control-allow-origin": "*",
      },
    });
  };

  try {
    const token = "header.payload.signature";
    const response = await worker.fetch(
      new Request(
        `https://proj-${projectId}.devsites.example.com/?token=${encodeURIComponent(token)}`,
        { headers: { "sec-fetch-dest": "iframe" } },
      ),
      workerEnvironment(),
      {},
    );

    assert.equal(response.status, 200);
    assert.equal(
      new URL(upstreamUrl).searchParams.get("token"),
      token,
    );
    assert.match(response.headers.get("cache-control") ?? "", /private/);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(response.headers.get("cdn-cache-control"), "no-store");
    assert.equal(response.headers.has("access-control-allow-origin"), false);
    assert.match(response.headers.get("vary") ?? "", /Cookie/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("private preview permits auth callbacks and reloads only with the matching test session", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: new URL(typeof input === "string" ? input : input.url), headers: new Headers(init?.headers) });
    return new Response("<html>authorized authentication test</html>");
  };

  try {
    const cookie = `bump_auth_preview_${projectId}=1; preview_token_${projectId}=active-preview-jwt`;
    for (const path of [
      "/?bump_auth=callback&code=provider-code&access_token=provider-access&refresh_token=provider-refresh&id_token=provider-id&token_hash=provider-hash#error=provider-error",
      "/?bump_auth=recovery&code=recovery-code",
      "/#/private-dashboard",
    ]) {
      const response = await worker.fetch(
        new Request(`https://proj-${projectId}.devsites.example.com${path}`, {
          headers: {
            cookie,
            "sec-fetch-dest": "document",
            authorization: "Bearer provider-session-token",
            referer: "https://provider.example/callback?code=private-provider-code",
          },
        }),
        workerEnvironment(),
        {},
      );
      assert.equal(response.status, 200);
      assert.match(response.headers.get("cache-control") ?? "", /private.*no-store/);
      assert.equal(response.headers.get("cloudflare-cdn-cache-control"), "no-store");
    }

    assert.equal(calls.length, 3);
    for (const { url, headers } of calls) {
      assert.equal(url.origin, "https://devbuilder.example.com");
      assert.equal(url.pathname, `/api/projects/${projectId}/preview/`);
      assert.equal(url.search, "", "Provider credentials and auth state must stay in the browser callback");
      assert.equal(url.hash, "");
      assert.equal(headers.get("cookie"), cookie, "Main must receive the preview credential for authorization");
      assert.equal(headers.has("authorization"), false);
      assert.equal(headers.has("referer"), false);
      assert.equal(headers.get("sec-fetch-dest"), "document");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("private preview rejects incomplete or other-project auth test sessions", async () => {
  const originalFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async () => {
    upstreamCalls += 1;
    return new Response("<html>must not be served</html>");
  };

  try {
    const otherProject = "507f191e810c19729de860ea";
    for (const cookie of [
      "",
      `bump_auth_preview_${projectId}=1`,
      `bump_auth_preview_${projectId}=1; preview_token_${projectId}=`,
      `preview_token_${projectId}=active-preview-jwt`,
      `bump_auth_preview_${projectId}=0; preview_token_${projectId}=active-preview-jwt`,
      `bump_auth_preview_${otherProject}=1; preview_token_${projectId}=active-preview-jwt`,
      `bump_auth_preview_${projectId}=1; preview_token_${otherProject}=other-preview-jwt`,
      `bump_auth_preview_${otherProject}=1; preview_token_${otherProject}=other-preview-jwt`,
    ]) {
      const response = await worker.fetch(
        new Request(`https://proj-${projectId}.devsites.example.com/?bump_auth_test=1&bump_auth=recovery&code=provider-code`, {
          headers: { cookie, "sec-fetch-dest": "document" },
        }),
        workerEnvironment(),
        {},
      );
      assert.equal(response.status, 401, `Unexpected preview access for cookie: ${cookie}`);
      assert.match(response.headers.get("cache-control") ?? "", /no-store/);
      assert.equal(response.headers.has("set-cookie"), false);
    }
    assert.equal(upstreamCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("private preview auth marker cannot override an expired or revoked upstream credential", async () => {
  const originalFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async (_input, init) => {
    upstreamCalls += 1;
    assert.match(new Headers(init?.headers).get("cookie") ?? "", /expired-preview-jwt/);
    return new Response("Preview token expired", {
      status: 401,
      headers: { "cache-control": "public, max-age=3600" },
    });
  };

  try {
    const response = await worker.fetch(
      new Request(`https://proj-${projectId}.devsites.example.com/?bump_auth=callback&code=provider-code`, {
        headers: {
          cookie: `bump_auth_preview_${projectId}=1; preview_token_${projectId}=expired-preview-jwt`,
          "sec-fetch-dest": "document",
        },
      }),
      workerEnvironment(),
      {},
    );
    assert.equal(response.status, 401);
    assert.equal(await response.text(), "Preview token expired");
    assert.equal(upstreamCalls, 1, "Authorization failure must not be retried or replaced with content");
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(response.headers.get("cdn-cache-control"), "no-store");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("private preview only forwards the auth-test entry flag alongside an explicit preview token", async () => {
  const originalFetch = globalThis.fetch;
  const upstreamUrls = [];
  globalThis.fetch = async (input) => {
    upstreamUrls.push(new URL(typeof input === "string" ? input : input.url));
    return new Response("<html>authorized preview</html>");
  };

  try {
    const cookie = `bump_auth_preview_${projectId}=1; preview_token_${projectId}=active-preview-jwt`;
    const cases = [
      ["token=entry-jwt&bump_auth_test=1&code=provider-code&access_token=provider-access", "entry-jwt", "1"],
      ["token=entry-jwt", "entry-jwt", null],
      ["token=entry-jwt&bump_auth_test=true", "entry-jwt", null],
      ["token=entry-jwt&bump_auth_test=0", "entry-jwt", null],
      ["bump_auth_test=1&bump_auth=callback&code=provider-code", null, null],
      ["token=&bump_auth_test=1&refresh_token=provider-refresh", null, null],
    ];
    for (const [index, [query, token, flag]] of cases.entries()) {
      const response = await worker.fetch(
        new Request(`https://proj-${projectId}.devsites.example.com/?${query}`, {
          headers: { ...(index === 0 ? {} : { cookie }), "sec-fetch-dest": "document" },
        }),
        workerEnvironment(),
        {},
      );
      assert.equal(response.status, 200);
      const upstream = upstreamUrls.at(-1);
      assert.equal(upstream.searchParams.get("token"), token);
      assert.equal(upstream.searchParams.get("bump_auth_test"), flag);
      assert.deepEqual([...upstream.searchParams.keys()].sort(), [token ? "token" : null, flag ? "bump_auth_test" : null].filter(Boolean).sort());
    }
    assert.equal(upstreamUrls.length, cases.length);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("private preview asset requests may use the project-scoped auth cookie", async () => {
  const originalFetch = globalThis.fetch;
  let upstreamCookie = "";
  globalThis.fetch = async (_input, init) => {
    upstreamCookie = new Headers(init?.headers).get("cookie") ?? "";
    return new Response("asset", {
      headers: { "cache-control": "public, max-age=31536000, immutable" },
    });
  };

  try {
    const cookie = `preview_token_${projectId}=active-jwt`;
    const response = await worker.fetch(
      new Request(`https://proj-${projectId}.devsites.example.com/assets/app-12345678.js`, {
        headers: {
          cookie,
          "sec-fetch-dest": "script",
        },
      }),
      workerEnvironment(),
      {},
    );

    assert.equal(response.status, 200);
    assert.equal(upstreamCookie, cookie);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("private preview version is selected by its hostname for root-relative assets", async () => {
  const originalFetch = globalThis.fetch;
  const previewId = "a".repeat(32);
  const upstreams = [];
  globalThis.fetch = async (input) => {
    upstreams.push(new URL(input));
    return new Response("asset");
  };
  try {
    const headers = {
      cookie: `preview_token_${projectId}=active-jwt`,
      "sec-fetch-dest": "script",
    };
    const asset = "/assets/app-12345678.js";
    for (const url of [
      `https://proj-${projectId}-${previewId}.devsites.example.com${asset}`,
      `https://proj-${projectId}.devsites.example.com${asset}?previewId=${previewId}`,
    ]) {
      const response = await worker.fetch(new Request(url, { headers }), workerEnvironment(), {});
      assert.equal(response.status, 200);
    }
    assert.equal(upstreams[0].searchParams.get("previewId"), previewId);
    assert.equal(upstreams[1].searchParams.get("previewId"), null);
    assert.ok(upstreams.every(url => url.pathname.endsWith(asset)));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("private preview retries a transient proxy startup failure", async () => {
  const originalFetch = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = async () => {
    attempts += 1;
    if (attempts === 1) {
      return new Response("Upstream service unavailable", { status: 502 });
    }
    return new Response("<html>ready</html>");
  };

  try {
    const response = await worker.fetch(
      new Request(
        `https://proj-${projectId}.devsites.example.com/?token=header.payload.signature`,
        { headers: { "sec-fetch-dest": "iframe" } },
      ),
      workerEnvironment(),
      {},
    );

    assert.equal(response.status, 200);
    assert.equal(attempts, 2);
    assert.equal(await response.text(), "<html>ready</html>");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function assertPrivateAuthResponse(response) {
  assert.match(response.headers.get("cache-control") ?? "", /private.*no-store/);
  assert.equal(response.headers.get("cdn-cache-control"), "no-store");
  assert.equal(response.headers.get("cloudflare-cdn-cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
}

test("published Worker exchanges a Node-issued project handoff for a host-only cookie", async () => {
  const restoreFetch = mockPublishedFetch();
  try {
    const now = Math.floor(Date.now() / 1000);
    const handoff = jwt.sign(
      {
        sub: "auth0|published-user",
        projectId,
        visibility: "workspace",
        purpose: "published-auth-handoff",
        iat: now,
        exp: now + 120,
      },
      secret,
      { algorithm: "HS256" },
    );
    const requestUrl =
      `https://site.customer.test/private?tab=one&__bumpai_auth=${encodeURIComponent(handoff)}`;
    const exchange = await worker.fetch(
      new Request(requestUrl),
      workerEnvironment(),
      {},
    );

    assert.equal(exchange.status, 302);
    assertPrivateAuthResponse(exchange);
    assert.equal(
      exchange.headers.get("location"),
      "https://site.customer.test/private?tab=one",
    );
    const setCookie = exchange.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /^bumpai_published_auth=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Secure/);
    assert.match(setCookie, /SameSite=Lax/);
    assert.doesNotMatch(setCookie, /Domain=/i);

    const sessionCookie = setCookie.split(";")[0];
    const session = jwt.verify(sessionCookie.slice("bumpai_published_auth=".length), secret, { algorithms: ["HS256"] });
    assert.equal(session.sub, "auth0|published-user");
    assert.equal(session.projectId, projectId);
    assert.equal(session.visibility, "workspace");
    assert.equal(session.purpose, "published-auth-session");
    const authorized = await worker.fetch(
      new Request("https://site.customer.test/private", {
        headers: { cookie: sessionCookie },
      }),
      workerEnvironment(),
      {},
    );
    assert.equal(authorized.status, 200);
    assert.equal(await authorized.text(), "<html><head></head><body>authorized</body></html>");
  } finally {
    restoreFetch();
  }
});

test("published Worker stops rejected handoffs without leaking credentials or automatically retrying", async () => {
  const restoreFetch = mockPublishedFetch();
  try {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      sub: "auth0|published-user",
      projectId,
      visibility: "workspace",
      purpose: "published-auth-handoff",
      iat: now,
      exp: now + 120,
    };
    const rejected = [
      ["different project", jwt.sign({ ...claims, projectId: "507f191e810c19729de860ea" }, secret)],
      ["different secret", jwt.sign(claims, `${secret}-different`)],
      ["expired", jwt.sign({ ...claims, iat: now - 180, exp: now - 60 }, secret)],
      ["different visibility", jwt.sign({ ...claims, visibility: "selected" }, secret)],
      ["different purpose", jwt.sign({ ...claims, purpose: "published-auth-session" }, secret)],
      ["malformed", '\"><script>alert("credential-must-not-be-reflected")</script>'],
      ["empty", ""],
    ];
    for (const [reason, handoff] of rejected) {
      const url = new URL("https://site.customer.test/private?tab=one#details");
      url.searchParams.append("__bumpai_auth", handoff);
      url.searchParams.append("__bumpai_auth", "duplicate-secret-must-not-be-reflected");
      const response = await worker.fetch(new Request(url), workerEnvironment(), {});

      assert.equal(response.status, 401, reason);
      assertPrivateAuthResponse(response);
      assert.equal(response.headers.has("location"), false, reason);
      assert.equal(response.headers.has("set-cookie"), false, reason);
      assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
      assert.match(response.headers.get("content-security-policy") ?? "", /default-src 'none'/);
      const body = await response.text();
      assert.match(body, /<h1>Sign-in could not be completed<\/h1>/);
      assert.doesNotMatch(body, /<script|http-equiv|__bumpai_auth|duplicate-secret-must-not-be-reflected/i);
      if (handoff) {
        assert.equal(body.includes(handoff), false, reason);
        assert.equal(body.includes(encodeURIComponent(handoff)), false, reason);
      }
      const retry = new URL(body.match(/<a href="([^"]+)"/)[1].replaceAll("&amp;", "&"));
      assert.equal(retry.origin, "https://devbuilder.example.com");
      assert.equal(retry.pathname, "/api/published-auth");
      assert.equal(retry.searchParams.get("projectId"), projectId);
      assert.equal(retry.searchParams.get("returnTo"), "https://site.customer.test/private?tab=one#details");
    }
  } finally {
    restoreFetch();
  }
});

test("published Worker cleans stale handoffs when an existing session still authorizes the project", async () => {
  const restoreFetch = mockPublishedFetch();
  try {
    const now = Math.floor(Date.now() / 1000);
    const session = await signJwt({
      sub: "auth0|published-user", projectId, visibility: "workspace",
      purpose: "published-auth-session", iat: now, exp: now + 86400,
    }, secret);
    const headers = { cookie: `bumpai_published_auth=${session}` };
    const response = await worker.fetch(
      new Request("https://site.customer.test/private?__bumpai_auth=stale-secret&tab=one", { headers }),
      workerEnvironment(), {},
    );
    assert.equal(response.status, 302);
    assertPrivateAuthResponse(response);
    assert.equal(response.headers.get("location"), "https://site.customer.test/private?tab=one");
    assert.equal(response.headers.has("set-cookie"), false, "Cleaning a stale handoff must not extend the session");
    const content = await worker.fetch(new Request(response.headers.get("location"), { headers }), workerEnvironment(), {});
    assert.equal(content.status, 200);
    assert.equal(await content.text(), "<html><head></head><body>authorized</body></html>");
  } finally {
    restoreFetch();
  }
});

test("published Worker does not clean rejected handoffs using an expired or unrelated session", async () => {
  const restoreFetch = mockPublishedFetch();
  try {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      sub: "auth0|published-user", projectId, visibility: "workspace",
      purpose: "published-auth-session", iat: now, exp: now + 86400,
    };
    for (const sessionClaims of [
      { ...claims, iat: now - 180, exp: now - 60 },
      { ...claims, projectId: "507f191e810c19729de860ea" },
      { ...claims, visibility: "selected" },
      { ...claims, purpose: "published-auth-handoff" },
    ]) {
      const session = jwt.sign(sessionClaims, secret);
      const response = await worker.fetch(
        new Request("https://site.customer.test/?__bumpai_auth=rejected", {
          headers: { cookie: `bumpai_published_auth=${session}` },
        }), workerEnvironment(), {},
      );
      assert.equal(response.status, 401);
      assertPrivateAuthResponse(response);
      assert.equal(response.headers.has("location"), false);
      assert.equal(response.headers.has("set-cookie"), false);
      assert.equal((await response.text()).includes(session), false);
    }
  } finally {
    restoreFetch();
  }
});

test("published Worker starts sign-in privately when no handoff or authorized session is present", async () => {
  const restoreFetch = mockPublishedFetch();
  try {
    const response = await worker.fetch(new Request("https://site.customer.test/private?tab=one"), workerEnvironment(), {});
    assert.equal(response.status, 302);
    assertPrivateAuthResponse(response);
    const auth = new URL(response.headers.get("location"));
    assert.equal(auth.origin, "https://devbuilder.example.com");
    assert.equal(auth.pathname, "/api/published-auth");
    assert.equal(auth.searchParams.get("returnTo"), "https://site.customer.test/private?tab=one");
  } finally {
    restoreFetch();
  }
});

test("published Worker returns only headers for a rejected HEAD handoff", async () => {
  const restoreFetch = mockPublishedFetch();
  try {
    const response = await worker.fetch(
      new Request("https://site.customer.test/?__bumpai_auth=invalid", { method: "HEAD" }), workerEnvironment(), {},
    );
    assert.equal(response.status, 401);
    assertPrivateAuthResponse(response);
    assert.equal(await response.text(), "");
  } finally {
    restoreFetch();
  }
});

test("published Worker still serves public sites without requiring a handoff or session", async (context) => {
  const restoreFetch = mockPublishedFetch("public");
  const restoreRewriter = mockHtmlRewriter();
  context.after(restoreRewriter);
  try {
    for (const path of ["/private", "/private?__bumpai_auth=stale-secret"]) {
      const response = await worker.fetch(new Request(`https://site.customer.test${path}`), workerEnvironment(), {});
      assert.equal(response.status, 200);
      assert.equal(response.headers.has("location"), false);
      assert.equal(response.headers.has("set-cookie"), false);
      assert.match(await response.text(), /<head><script defer src="\/.well-known\/bump-analytics.js"><\/script><\/head><body>authorized<\/body>/);
    }
  } finally {
    restoreFetch();
  }
});

function mockHtmlRewriter() {
  globalThis.HTMLRewriter = class {
    on(selector, handler) {
      assert.equal(selector, "head");
      handler.element({ prepend: (markup, options) => {
        assert.equal(options.html, true);
        this.markup = markup;
      } });
      return this;
    }
    async transform(response) {
      return new Response((await response.text()).replace("<head>", "<head>" + this.markup), response);
    }
  };
  return () => { delete globalThis.HTMLRewriter; };
}

test("published analytics forwards a body signed for the mapped project and rejects cross-origin events", async (context) => {
  const env = workerEnvironment();
  const origin = "https://site.customer.test";
  const event = { id: "fixture-view" };
  let received = 0;
  context.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    assert.equal(url.pathname, "/api/internal/published-analytics");
    assert.equal(url.searchParams.get("projectId"), projectId);
    assert.equal(options.method, "POST");
    const headers = new Headers(options.headers);
    const hash = createHash("sha256").update(options.body).digest("hex");
    const expected = createHmac("sha256", env.WORKER_ORIGIN_SIGNING_KEY).update([
      "POST", url.pathname, url.search.slice(1), hash,
      headers.get("x-bump-timestamp"), headers.get("x-bump-nonce"), env.ENVIRONMENT,
    ].join("\n")).digest("base64url");
    assert.equal(headers.get("x-bump-content-sha256"), hash);
    assert.equal(headers.get("x-bump-signature"), expected);
    assert.deepEqual(JSON.parse(options.body).view, event);
    received++;
    return new Response(null, { status: 204 });
  });
  const send = (headers = {}, body = JSON.stringify(event), host = origin) => worker.fetch(new Request(host + "/.well-known/bump-analytics", {
    method: "POST", body,
    headers: { Origin: origin, "Sec-Fetch-Site": "same-origin", "User-Agent": "Browser", ...headers },
  }), env);
  assert.equal((await send({ Origin: "https://other.test" })).status, 403);
  assert.equal((await send({ "Sec-GPC": "1" })).status, 204);
  assert.equal((await send({}, "x".repeat(1025))).status, 413);
  assert.equal((await send({}, "{")).status, 400);
  assert.equal((await send({}, undefined, `https://proj-${projectId}.devsites.example.com`)).status, 404);
  assert.equal((await send()).status, 204);
  assert.equal(received, 1);
});

test("published Worker fails closed when visibility cannot be verified", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("Unavailable", { status: 503 });

  try {
    const response = await worker.fetch(
      new Request("https://site.customer.test/private"),
      workerEnvironment(),
      {},
    );
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Worker fails closed when a required production binding is missing or points to DEV", async () => {
  let originCalled = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    originCalled = true;
    return new Response("unexpected");
  };
  try {
    const missing = workerEnvironment();
    delete missing.WORKER_ORIGIN_SIGNING_KEY;
    assert.equal((await worker.fetch(new Request("https://devsites.example.com/"), missing, {})).status, 503);

    const crossed = {
      ...workerEnvironment(),
      ENVIRONMENT: "prod",
      STATIC_DOMAIN: "sites.example.com",
      LIVE_RUNNER_DOMAIN: "runner.example.com",
      EXPRESS_ORIGIN: "https://devbuilder.example.com",
      EXPRESS_HOST: "devbuilder.example.com",
      PUBLISHED_BUCKET: "bumpai-published-dev-your-cloud-project",
    };
    assert.equal((await worker.fetch(new Request("https://sites.example.com/"), crossed, {})).status, 503);
    assert.equal(originCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("static apex uses only the fixed signed-object endpoint", async () => {
  const originalFetch = globalThis.fetch;
  const paths = [];
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    paths.push(url.pathname);
    if (url.pathname === "/api/internal/published-apex-object") {
      assert.equal(url.searchParams.get("objectPath"), "index.html");
      return Response.json({
        url: "https://storage.googleapis.com/private-bucket/platform-root/index.html?signed=yes",
        contentType: "text/html",
        cacheControl: "public, max-age=300",
      });
    }
    if (url.hostname === "storage.googleapis.com") return new Response("<html>apex</html>");
    throw new Error(`Unexpected fetch ${url}`);
  };
  try {
    const response = await worker.fetch(new Request("https://devsites.example.com/"), workerEnvironment(), {});
    assert.equal(response.status, 200);
    assert.deepEqual(paths, ["/api/internal/published-apex-object", "/private-bucket/platform-root/index.html"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("encoded path traversal is rejected before origin lookup", async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return new Response("unexpected"); };
  try {
    const response = await worker.fetch(
      new Request("https://devsites.example.com/%252e%252e/private"),
      workerEnvironment(),
      {},
    );
    assert.equal(response.status, 400);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
