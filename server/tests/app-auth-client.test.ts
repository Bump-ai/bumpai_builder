import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import ts from "typescript";
const source = readFileSync(
  new URL("../services/app-auth/template/client.ts.txt", import.meta.url),
  "utf8",
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const projectId = "123456789012345678901234";
function runtime(
  url: string,
  flow?: object,
  retainedLocal?: Map<string, string>,
  networkFailures: Record<string, number> = {},
  beforeResponse?: (action: string) => Promise<Response | void>,
) {
  const local = retainedLocal ?? new Map<string, string>(),
    session = new Map<string, string>();
  if (flow) session.set(`bump-app-flow-${projectId}`, JSON.stringify(flow));
  const storage = (map: Map<string, string>) => ({
    getItem: (key: string) => map.get(key) || null,
    setItem: (key: string, value: string) => map.set(key, value),
    removeItem: (key: string) => map.delete(key),
  });
  const location = new URL(url),
    requests: Array<{ url: string; body: any }> = [];
  const attempts = new Map<string, number>();
  const exports: any = {};
  const window: any = new EventTarget();
  let observedHash = location.hash;
  window.addEventListener('popstate', () => { observedHash = location.hash; });
  window.top = window;
  window.self = window;
  vm.runInNewContext(compiled, {
    exports,
    require: () => ({
      authConfig: { projectId, origin: "https://devbuilder.example.com" },
    }),
    URL,
    URLSearchParams,
    TextEncoder,
    AbortController,
    DOMException,
    crypto: webcrypto,
    btoa,
    window,
    PopStateEvent: Event,
    location,
    localStorage: storage(local),
    sessionStorage: storage(session),
    history: {
      state: null,
      replaceState: (_state: unknown, _title: string, value: URL) => {
        location.href = value.href;
      },
    },
    setTimeout: (callback: () => void,ms:number) => setTimeout(callback,Math.min(ms,10)),
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: async (target: string | URL, options: any) => {
      if (options.method === "GET") {
        const bootstrap = new URL(String(target));
        assert.equal(bootstrap.origin, location.origin);
        assert.equal(bootstrap.searchParams.get("bump_auth_test"), "1");
        assert.equal(bootstrap.searchParams.get("token"), "preview-jwt");
        assert.equal(options.credentials, "same-origin");
        requests.push({ url: String(target), body: null });
        return new Response("", { status: 200 });
      }
      // Credentials must already be removed before the first network request.
      assert.equal(location.searchParams.has("token"), false);
      assert.equal(location.searchParams.has("code"), false);
      const body = JSON.parse(options.body);
      attempts.set(body.action, (attempts.get(body.action) || 0) + 1);
      const override = await beforeResponse?.(body.action);
      if (override) return override;
      if (networkFailures[body.action] > 0) {
        networkFailures[body.action]--;
        throw new TypeError("Failed to fetch");
      }
      requests.push({ url: String(target), body });
      return Response.json(
        body.action === "config"
          ? { methods: ["email", "bump"], signupEnabled: true }
          : body.action === 'logout' ? { ok: true } : { token: "session-token", user: { id: "visitor" } },
      );
    },
  });
  return { client: exports, local, session, location, requests, attempts, window, routerHash: () => observedHash };
}

test("embedded login only handles the initiating popup, platform origin, method and state", async () => {
  const app = runtime(`https://proj-${projectId}.devsites.example.com/#/board`);
  app.window.top = {};
  let send!: (event: object) => void;
  app.window.addEventListener = (_name: string, listener: typeof send) => { send = listener; };
  app.window.removeEventListener = () => {};
  let started!: (url: URL) => void;
  const navigation = new Promise<URL>(resolve => { started = resolve; });
  const popup = { closed: false, close() { this.closed = true; }, location: { replace(url: string) { started(new URL(url)); } } };
  app.window.open = () => popup;
  const signingIn = app.client.signInWith("google");
  const url = await navigation;
  assert.equal(url.searchParams.get("response_mode"), "popup");
  const data = { type: "bump:app-auth-result", state: url.searchParams.get("state"), method: "google", code: "a".repeat(43) };
  const valid = { origin: url.origin, source: popup, data };
  send({ ...valid, source: app.window.top });
  send({ ...valid, origin: "https://other.example" });
  send({ ...valid, data: { ...data, state: "unrelated" } });
  send({ ...valid, data: { ...data, method: "bump" } });
  send({ ...valid, data: { ...data, code: null, error: "access_denied" } });
  await assert.rejects(signingIn, /cancelled/);
  assert.equal(app.requests.length, 0);
  assert.equal(app.local.size, 0);
  assert.equal(popup.closed, true);
  app.window.open = () => null;
  await assert.rejects(app.client.signInWith("bump"), /Allow pop-ups/);
});

test('logout clears credentials and cached identity even when server revocation fails', async () => {
  const local = new Map([[`bump-app-session-${projectId}`, 'old-token']]);
  const app = runtime('https://site.devsites.example.com/', undefined, local, { logout: 1 });
  assert.equal((await app.client.initializeAuth()).user.id, 'visitor');
  app.session.set(`bump-app-flow-${projectId}`, 'old-flow');
  const pending = app.client.signOut();
  assert.equal(local.has(`bump-app-session-${projectId}`), false);
  assert.equal(app.session.size, 0);
  const result = await pending;
  assert.equal(result.serverRevoked, false);
  assert.match(result.warning, /could not be confirmed/);
  assert.equal(app.attempts.get('logout'), 1);
  assert.equal((await app.client.initializeAuth()).user, null);
});

test('a delayed logout response cannot remove a newer login token', async () => {
  const local = new Map([[`bump-app-session-${projectId}`, 'old-token']]);
  let finish!: () => void;
  const app = runtime('https://site.devsites.example.com/', undefined, local, {}, async action => {
    if (action === 'logout') await new Promise<void>(resolve => { finish = resolve; });
  });
  const pending = app.client.signOut();
  assert.equal(local.size, 0);
  await app.client.signIn('new-user@example.test', 'synthetic-password');
  assert.equal(local.get(`bump-app-session-${projectId}`), 'session-token');
  finish();
  const result = await pending;
  assert.equal(result.serverRevoked, true);
  assert.equal(result.warning, null);
  assert.equal(local.get(`bump-app-session-${projectId}`), 'session-token');
  assert.equal(app.attempts.get('logout'), 1);
});

test('an old unauthorized logout response cannot clear a newer valid login', async () => {
  const local = new Map([[`bump-app-session-${projectId}`, 'old-token']]);
  let finish!: () => void;
  const app = runtime('https://site.devsites.example.com/', undefined, local, {}, async action => {
    if (action === 'logout') {
      await new Promise<void>(resolve => { finish = resolve; });
      return Response.json({error: 'The old session expired'}, {status: 401});
    }
  });
  const pending = app.client.signOut();
  await app.client.signIn('new-user@example.test', 'synthetic-password');
  finish();
  assert.equal((await pending).serverRevoked, false);
  assert.equal(local.get(`bump-app-session-${projectId}`), 'session-token');
  assert.equal((await app.client.initializeAuth()).user.id, 'visitor');
  assert.equal(app.attempts.get('logout'), 1);
});

test('the maintained provider hides private UI immediately and fences stale logout warnings', async () => {
  const providerSource = readFileSync(new URL('../services/app-auth/template/AuthProvider.tsx.txt', import.meta.url), 'utf8');
  const providerCode = ts.transpileModule(providerSource, { fileName: 'AuthProvider.tsx', compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  for (const newLogin of [false, true]) {
    const states: any[] = [];
    let finish!: (value: object) => void;
    const exports: any = {};
    vm.runInNewContext(providerCode, { exports, require: (name: string) => {
      if (name === 'react') return { createContext: () => ({Provider: 'provider'}), useEffect: () => {}, useState: (initial: any) => { const index = states.push(initial) - 1; return [initial, (next: any) => { states[index] = typeof next === 'function' ? next(states[index]) : next; }]; } };
      if (name === 'react/jsx-runtime') return {jsx: (type: unknown, props: object) => ({type, props})};
      if (name === './client') return {signOut: () => new Promise(resolve => { finish = resolve; })};
      return {};
    }});
    const value = exports.AuthProvider({children: null}).props.value;
    value.setUser({id: 'old-user'});
    const pending = value.signOut();
    assert.equal(states[0].user, null, 'Clearing the visible identity must not await the network');
    if (newLogin) value.setUser({id: 'new-user'});
    finish({serverRevoked: false, warning: 'Server revocation unconfirmed.'});
    await pending;
    assert.equal(states[0].user?.id ?? null, newLogin ? 'new-user' : null);
    assert.equal(states[0].error, newLogin ? null : 'Server revocation unconfirmed.');
  }
});
test("preview entry establishes a callback cookie and removes the preview JWT from its URL", async () => {
  const app = runtime(
    `https://proj-${projectId}.devsites.example.com/?v=1&token=preview-jwt#/auth`,
  );
  const result = await app.client.initializeAuth();
  assert.equal(result.error, null);
  assert.equal(app.requests.length, 2);
  assert.match(app.requests[0].url, /bump_auth_test=1/);
  assert.equal(app.requests[1].body.action, "config");
  assert.equal(app.location.searchParams.has("token"), false);
  assert.equal(app.location.searchParams.get("v"), "1");
});
test("callback is cleaned before networking and consumed once under repeated initialization", async () => {
  const app = runtime(
    "https://site.devsites.example.com/?bump_auth=bump&code=one-use-code&state=expected",
    {
      method: "bump",
      state: "expected",
      verifier: "private-verifier",
      createdAt: Date.now(),
    },
  );
  const [first, repeated] = await Promise.all([
    app.client.initializeAuth(),
    app.client.initializeAuth(),
  ]);
  assert.ok(first.user, first.error);
  assert.equal(first.user.id, "visitor");
  assert.equal(first, repeated);
  assert.equal(
    app.requests.filter((request) => request.url.includes("/token?")).length,
    1,
  );
  assert.equal(app.requests.at(-1)!.body.code_verifier, "private-verifier");
  assert.equal(app.session.size, 0);
  assert.equal(app.location.search, "");
});
test("published app restores its own session after a fresh browser page", async () => {
  const first = runtime("https://focusflow.devsites.example.com/");
  await first.client.signIn("visitor@example.com", "example-password");
  assert.equal(
    first.local.get(`bump-app-session-${projectId}`),
    "session-token",
  );

  const reopened = runtime(
    "https://focusflow.devsites.example.com/",
    undefined,
    first.local,
  );
  const restored = await reopened.client.initializeAuth();
  assert.equal(restored.user?.id, "visitor");
  assert.equal(reopened.requests.at(-1)?.body.action, "session");
  assert.equal(reopened.session.size, 0);
});

test("link callbacks send the one-use intent and return to the signed-in account settings", async () => {
  const local = new Map([[`bump-app-session-${projectId}`, "existing-session"]]);
  const app = runtime("https://site.devsites.example.com/?bump_auth=google&code=proof&state=expected", {
    linking: true, method: "google", state: "expected", verifier: "private-verifier",
    linkTicket: "private-intent", returnHash: "#/profile/settings", createdAt: Date.now(),
  }, local);
  const result = await app.client.initializeAuth();
  assert.equal(result.error, null);
  assert.equal(result.user.id, "visitor");
  assert.equal(app.routerHash(), "#/profile/settings");
  assert.equal(app.requests.at(-1)?.body.linkTicket, "private-intent");
  assert.equal(app.location.hash, "#/profile/settings");
  assert.equal(app.session.size, 0);
});
test("cancelling a provider link restores the original account and displays the callback error", async () => {
  const local = new Map([[`bump-app-session-${projectId}`, "session-token"]]);
  const app = runtime("https://site.devsites.example.com/?bump_auth=bump&error=access_denied&state=expected", {
    linking: true, method: "bump", state: "expected", linkTicket: "private-intent",
    returnHash: "#/account", createdAt: Date.now(),
  }, local);
  const result = await app.client.initializeAuth();
  assert.match(result.error, /cancelled/);
  assert.equal(app.routerHash(), "#/account");
  assert.equal(result.user.id, "visitor");
  assert.equal(app.location.hash, "#/account");
  assert.equal(app.requests.some(req => req.url.includes("/token?")), false);
});
test("published app survives one transient failure on config and session reads", async () => {
  const local = new Map([[`bump-app-session-${projectId}`, "session-token"]]);
  const app = runtime("https://focusflow.devsites.example.com/", undefined, local, {
    config: 1,
    session: 1,
  });
  const restored = await app.client.initializeAuth();
  assert.equal(restored.error, null);
  assert.equal(restored.user?.id, "visitor");
  assert.equal(app.attempts.get("config"), 2);
  assert.equal(app.attempts.get("session"), 2);
  assert.equal(local.get(`bump-app-session-${projectId}`), "session-token");
});
test("wrong state, stale state, cancellation and duplicate callback fields never exchange a code", async () => {
  for (const [suffix, flow] of [
    ["&state=wrong", { state: "expected" }],
    ["&state=expected", { state: "expected", createdAt: Date.now() - 700000 }],
    ["&state=expected&error=access_denied", { state: "expected" }],
    ["&state=expected&code=second-code", { state: "expected" }],
  ] as const) {
    const app = runtime(
      `https://site.devsites.example.com/?bump_auth=bump&code=code${suffix}`,
      { method: "bump", verifier: "verifier", createdAt: Date.now(), ...flow },
    );
    const result = await app.client.initializeAuth();
    assert.ok(result.error);
    assert.equal(result.user, null);
    assert.equal(app.requests.length, 1);
    assert.equal(app.local.size, 0);
  }
});
test("invitation link token stays in memory and is consumed only when a password is submitted", async () => {
  const app = runtime(
    "https://site.devsites.example.com/?bump_auth=invite&token=invitation",
  );
  const state = await app.client.initializeAuth();
  assert.equal(state.emailAction, "invite");
  assert.equal(app.local.size, 0);
  assert.equal(app.location.search, "");
  assert.equal(app.requests.length, 1);
  await app.client.finishPassword("invite", "local-test-password");
  assert.equal(app.requests.at(-1)!.body.token, "invitation");
  assert.equal([...app.local.values()].includes("invitation"), false);
});
test("numeric verification defers consumption until the code is entered and clears callback proof from the URL", async () => {
  const app = runtime(
    "https://site.devsites.example.com/?bump_auth=verify&token=flow-id&code_mode=1",
  );
  const state = await app.client.initializeAuth();
  assert.equal(state.emailAction, "verify");
  assert.equal(state.emailCodeRequired, true);
  assert.equal(app.requests.length, 1);
  assert.equal(app.location.search, "");
  await app.client.finishPassword("verify", "", "12345678");
  assert.equal(app.requests.at(-1)!.body.code, "12345678");
  assert.equal(app.requests.at(-1)!.body.token, "flow-id");
  assert.equal(app.requests.at(-1)!.body.password, undefined);
});
test("email-change confirmation carries only the one-use in-memory proof and does not reuse passwords", async () => {
  const app = runtime(
    "https://site.devsites.example.com/?bump_auth=email_change_new&token=email-flow&code_mode=1",
  );
  const state = await app.client.initializeAuth();
  assert.equal(state.emailAction, "email_change_new");
  assert.equal(state.emailCodeRequired, true);
  await app.client.confirmEmailChange("email_change_new", "12345678");
  assert.equal(app.requests.at(-1)!.body.action, "email_change_new");
  assert.equal(app.requests.at(-1)!.body.token, "email-flow");
  assert.equal(app.requests.at(-1)!.body.password, undefined);
  assert.equal(app.location.search, "");
});
