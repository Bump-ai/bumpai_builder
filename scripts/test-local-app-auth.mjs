// Isolated native app-auth integration checks. Requires only the local MongoDB.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { localEnvironment } from "./local-env.mjs";
Object.assign(process.env, localEnvironment());
const postgresMode = process.env.BUMP_TEST_APP_DATABASE === "true";
if (postgresMode)
  process.env.BUMP_DATABASE_NAMESPACE = `bump_test_${randomBytes(3).toString("hex")}`;
const [
  { default: express },
  { default: mongoose },
  { default: publicRoutes },
  { default: usersRoutes },
  models,
  accounts,
  policy,
  localAuth,
  { default: Project },
] = await Promise.all([
  import("express"),
  import("mongoose"),
  import("../server/routes/appAuthRoutes.ts"),
  import("../server/routes/projectUsersRoutes.ts"),
  import("../server/models/AppAuth.mongoose.ts"),
  import("../server/services/app-auth/accounts.ts"),
  import("../server/services/app-auth/policy.ts"),
  import("../server/local/auth.ts"),
  import("../server/models/ProjectMetadata.mongoose.ts"),
]);
const { AppAuthSettings, AppUser, AppSession, AppAuthRequest, AppDevMail } =
  postgresMode ? await import("../server/services/app-auth/store.ts") : models;
const postgresProjects = [];
const database = `bump_app_auth_test_${randomBytes(6).toString("hex")}`;
let server;
const checks = [];
function pass(name) {
  checks.push(name);
  console.log(`PASS ${name}`);
}
try {
  await mongoose.connect(process.env.MONGODB_URI, { dbName: database });
  await Promise.all(Object.values(models).map((model) => model.init()));
  const workspaceId = new mongoose.Types.ObjectId();
  async function project(name) {
    return Project.create({
      workspaceId,
      userId: "local|owner",
      creatorId: "local|owner",
      name,
      aiProjectId: new mongoose.Types.ObjectId(),
      projectPath: `test/${name}`,
      publishedUrl: `http://${name}.published.bump.localhost:3102/`,
      publishVisibility: "public",
    });
  }
  const first = await project("native-auth-one"),
    second = await project("native-auth-two");
  for (const item of [first, second])
    await AppAuthSettings.create({
      projectId: item._id,
      methods: ["email", "bump", "google"],
    });
  if (postgresMode) {
    const { ensureProjectBackend } = await import(
      "../server/services/app-database/service.ts"
    );
    for (const item of [first, second]) {
      postgresProjects.push(String(item._id));
      await ensureProjectBackend(String(item._id));
    }
    pass(
      "Native account storage migrated to project PostgreSQL with stable identities",
    );
    const secretService = await import(
      "../server/services/app-database/secrets.ts"
    );
    const secretProjectId = String(first._id),
      fixtureSecret = "local-fixture-api-key-unique-value";
    await assert.rejects(
      secretService.saveProjectSecret(secretProjectId, {
        name: "bad-key",
        value: fixtureSecret,
        expectedRevision: 0,
      }),
    );
    const createdSecret = await secretService.saveProjectSecret(
      secretProjectId,
      { name: "EXAMPLE_API_KEY", value: fixtureSecret, expectedRevision: 0 },
    );
    assert.equal(createdSecret.revision, 1);
    assert.equal(
      (await secretService.listProjectSecrets(secretProjectId)).secrets[0].name,
      "EXAMPLE_API_KEY",
    );
    assert.equal(
      (await secretService.listProjectSecrets(String(second._id))).secrets
        .length,
      0,
    );
    await assert.rejects(
      secretService.saveProjectSecret(secretProjectId, {
        name: "EXAMPLE_API_KEY",
        value: "wrong overwrite",
        expectedRevision: 0,
      }),
    );
    const { AppProjectSecret } = await import(
      "../server/models/AppProjectSecret.mongoose.ts"
    );
    const storedSecret = await AppProjectSecret.findOne({
      projectId: secretProjectId,
      name: "EXAMPLE_API_KEY",
    })
      .select("+ciphertext +iv +tag")
      .lean();
    assert.equal(JSON.stringify(storedSecret).includes(fixtureSecret), false);
    const { createDecipheriv, hkdfSync } = await import("node:crypto");
    const secretKey = Buffer.from(
      hkdfSync(
        "sha256",
        process.env.BUMP_DATABASE_ROLE_SECRET,
        Buffer.from(`local:${secretProjectId}`),
        "bump-project-secret-v1",
        32,
      ),
    );
    try {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        secretKey,
        Buffer.from(storedSecret.iv, "base64"),
      );
      decipher.setAAD(
        Buffer.from(
          `bump-project-secret-v1:local:${secretProjectId}:EXAMPLE_API_KEY`,
        ),
      );
      decipher.setAuthTag(Buffer.from(storedSecret.tag, "base64"));
      assert.equal(
        Buffer.concat([
          decipher.update(Buffer.from(storedSecret.ciphertext, "base64")),
          decipher.final(),
        ]).toString(),
        fixtureSecret,
      );
    } finally {
      secretKey.fill(0);
    }
    const rotatedSecret = await secretService.saveProjectSecret(
      secretProjectId,
      {
        name: "EXAMPLE_API_KEY",
        value: "rotated-local-only",
        expectedRevision: 1,
      },
    );
    assert.equal(rotatedSecret.revision, 2);
    await assert.rejects(
      secretService.deleteProjectSecret(secretProjectId, "EXAMPLE_API_KEY", 1),
    );
    assert.equal(
      (
        await secretService.deleteProjectSecret(
          secretProjectId,
          "EXAMPLE_API_KEY",
          2,
        )
      ).deleted,
      true,
    );
    assert.equal(
      (await secretService.listProjectSecrets(secretProjectId)).secrets.length,
      0,
    );
    pass(
      "Owner project secrets are AES-GCM encrypted, write-only, revision-fenced and isolated by project",
    );
    await secretService.saveProjectSecret(secretProjectId, {
      name: "PURGE_ME",
      value: "discard-with-project",
      expectedRevision: 0,
    });
    await secretService.saveProjectSecret(String(second._id), {
      name: "KEEP_ME",
      value: "preserve-other-project",
      expectedRevision: 0,
    });
    await secretService.purgeProjectSecrets(secretProjectId);
    assert.equal(
      (await secretService.listProjectSecrets(secretProjectId)).secrets.length,
      0,
    );
    assert.equal(
      (await secretService.listProjectSecrets(String(second._id))).secrets[0]
        .name,
      "KEEP_ME",
    );
    await secretService.purgeProjectSecrets(String(second._id));
    pass(
      "Project deletion purges only that project's environment-scoped encrypted secrets",
    );
  }
  const app = express();
  app.set("trust proxy", "loopback");
  app.use("/api/app-auth", publicRoutes);
  if (postgresMode)
    app.use(
      "/api/app-data",
      (await import("../server/routes/appDataRoutes.ts")).default,
    );
  if (postgresMode)
    app.use(
      "/runtime",
      (await import("../server/routes/appFunctionRuntimeRoutes.ts")).default,
    );
  app.use(express.json());
  if (postgresMode)
    app.use(
      "/projects/:id/database",
      async (req, res, next) => {
        req.project = await Project.findById(req.params.id);
        req.userId = "local|owner";
        req.userProjectRole = req.headers["x-test-role"] || "owner";
        next();
      },
      (await import("../server/routes/projectDatabaseRoutes.ts")).default,
    );
  // Test harness supplies the role/project normally provided by authenticated ownership middleware.
  app.use(
    "/projects/:id/users",
    async (req, res, next) => {
      req.project = await Project.findById(req.params.id);
      req.userId = "local|owner";
      req.userProjectRole = req.headers["x-test-role"] || "owner";
      next();
    },
    usersRoutes,
  );
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  if (postgresMode) {
    const secretOnly = await project("secrets-without-database");
    const secretsUrl = `${base}/projects/${secretOnly._id}/database/secrets`;
    const createSecret = await fetch(secretsUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "LOCAL_KEY",
        value: "local-only-value",
        expectedRevision: 0,
      }),
    });
    assert.equal(createSecret.status, 200);
    const metadata = await createSecret.json();
    assert.equal(metadata.name, "LOCAL_KEY");
    assert.equal(JSON.stringify(metadata).includes("local-only-value"), false);
    const ownerList = await fetch(secretsUrl);
    assert.equal(ownerList.status, 200);
    assert.equal((await ownerList.json()).secrets.length, 1);
    const viewerList = await fetch(secretsUrl, {
      headers: { "x-test-role": "viewer" },
    });
    assert.equal(viewerList.status, 403);
    const viewerWrite = await fetch(secretsUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-role": "viewer" },
      body: JSON.stringify({
        name: "OTHER_KEY",
        value: "no",
        expectedRevision: 0,
      }),
    });
    assert.equal(viewerWrite.status, 403);
    assert.equal(
      await (
        await import("../server/models/AppProjectSecret.mongoose.ts")
      ).AppProjectSecret.countDocuments({ projectId: String(secretOnly._id) }),
      1,
    );
    pass(
      "Project Secrets works before database provisioning and rejects non-owner metadata and writes",
    );
  }
  const origin = new URL(first.publishedUrl).origin;
  const callback = (kind) => `${origin}/?bump_auth=${kind}`;
  let accountRequestCount = 0;
  async function account(
    action,
    fields = {},
    token,
    item = first,
    requestOrigin = new URL(item.publishedUrl).origin,
  ) {
    const response = await fetch(`${base}/api/app-auth/${item._id}/account`, {
      method: "POST",
      headers: {
        Origin: requestOrigin,
        "Content-Type": "application/json",
        // Isolated fixture clients share one loopback socket. Rotate documented test IPs
        // to model separate clients without weakening the real production rate limits.
        "X-Forwarded-For": `198.51.100.${1 + Math.floor(accountRequestCount++ / 80)}`,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ action, ...fields }),
    });
    return {
      status: response.status,
      body: response.headers.get("content-type")?.includes("application/json")
        ? await response.json()
        : await response.text(),
      headers: response.headers,
    };
  }
  async function manage(
    suffix = "",
    method = "GET",
    body,
    role = "owner",
    item = first,
  ) {
    const response = await fetch(
      `${base}/projects/${item._id}/users${suffix}`,
      {
        method,
        headers: { "Content-Type": "application/json", "x-test-role": role },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    );
    return {
      status: response.status,
      body: response.headers.get("content-type")?.includes("application/json")
        ? await response.json()
        : await response.text(),
    };
  }
  async function emailToken(email, kind) {
    const mail = await AppDevMail.findOne({
      projectId: first._id,
      recipient: email,
    }).sort({ createdAt: -1 });
    assert.ok(mail);
    const url = new URL(mail.text.match(/http[^\s]+/)[0]);
    assert.equal(url.searchParams.get("bump_auth"), kind);
    return url.searchParams.get("token");
  }
  const password = "Local-auth-test-password-123!";
  const email = "signup@example.test";
  assert.equal(
    (await account("session", {}, undefined, first, "https://attacker.example"))
      .status,
    400,
  );
  for (const invalid of [
    `${origin}.evil.test/?bump_auth=bump`,
    `${origin}/?bump_auth=bump&bump_auth=google`,
    `${origin}/elsewhere?bump_auth=bump`,
    `${origin}/?bump_auth=bump#token`,
  ])
    await assert.rejects(policy.appCallback(invalid, first));
  assert.throws(() =>
    policy.verifiedIdentity({ sub: "real-user", email, email_verified: false }),
  );
  pass("Exact app callback and verified identity enforcement");
  assert.equal(
    (
      await account("signup", {
        email,
        password,
        name: "Visitor",
        callback: callback("verify"),
      })
    ).status,
    200,
  );
  assert.equal((await account("login", { email, password })).status, 401);
  const verifyToken = await emailToken(email, "verify");
  assert.equal(
    (await account("verify", { token: verifyToken }, undefined, second)).status,
    400,
  );
  const verified = await account("verify", { token: verifyToken });
  assert.equal(verified.status, 200);
  assert.equal(verified.body.user.verified, true);
  assert.equal((await account("verify", { token: verifyToken })).status, 400);
  assert.equal((await account("session", {}, verified.body.token)).status, 200);
  assert.equal(
    (await account("session", {}, verified.body.token, second)).status,
    401,
  );
  const stored = await AppUser.findOne({ projectId: first._id, email }).select(
    "+passwordHash",
  );
  assert.ok(stored.passwordHash.startsWith("scrypt1:"));
  assert.equal(
    JSON.stringify(verified.body).includes(stored.passwordHash),
    false,
  );
  assert.equal(
    await AppSession.countDocuments({ tokenHash: verified.body.token }),
    0,
  );
  assert.equal(
    (await account("login", { email, password: "incorrect" })).status,
    401,
  );
  const signedIn = await account("login", { email, password });
  assert.equal(signedIn.status, 200);
  pass(
    "Email signup, verification, password login and project-isolated hashed sessions",
  );
  await account("forgot", { email, callback: callback("reset") });
  const resetToken = await emailToken(email, "reset");
  const reset = await account("reset", {
    token: resetToken,
    password: `${password}new`,
  });
  assert.equal(reset.status, 200);
  assert.equal((await account("session", {}, signedIn.body.token)).status, 401);
  assert.equal(
    (await account("reset", { token: resetToken, password })).status,
    400,
  );
  assert.equal((await account("login", { email, password })).status, 401);
  assert.equal(
    (await account("login", { email, password: `${password}new` })).status,
    200,
  );
  await account("logout", {}, reset.body.token);
  assert.equal((await account("session", {}, reset.body.token)).status, 401);
  pass("One-use password reset and revocation of old sessions");
  assert.equal((await manage("", "GET", undefined, "editor")).status, 403);
  const direct = await manage("", "POST", {
    mode: "create",
    email: "manual@example.test",
    password,
  });
  assert.equal(direct.status, 201);
  const directLogin = await account("login", {
    email: "manual@example.test",
    password,
  });
  assert.equal(directLogin.status, 200);
  const invite = await manage("", "POST", {
    mode: "invite",
    email: "invite@example.test",
  });
  assert.equal(invite.status, 201);
  const invitationToken = await emailToken("invite@example.test", "invite");
  assert.equal(
    (await account("invite", { token: invitationToken, password })).status,
    200,
  );
  assert.equal(
    (await account("invite", { token: invitationToken, password })).status,
    400,
  );
  await manage(`/${direct.body.user.id}/access`, "PATCH", { suspended: true });
  assert.equal(
    (await account("session", {}, directLogin.body.token)).status,
    401,
  );
  assert.equal(
    (await account("login", { email: "manual@example.test", password })).status,
    401,
  );
  assert.equal(
    (
      await manage(
        `/${direct.body.user.id}/access`,
        "PATCH",
        { suspended: false },
        "owner",
        second,
      )
    ).status,
    404,
  );
  await manage(`/${direct.body.user.id}/access`, "PATCH", { suspended: false });
  assert.equal(
    (await account("login", { email: "manual@example.test", password })).status,
    200,
  );
  const list = await manage("?search=manual&days=30");
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.total, 1);
  assert.equal(list.body.buckets.length, 30);
  assert.equal(
    list.body.buckets.reduce((n, row) => n + row.count, 0),
    3,
  );
  assert.equal((await manage("?search=.*")).body.total, 0);
  pass(
    "Owner-only manual creation, invitations, search, signup counts and suspension",
  );
  const cookie = `${localAuth.LOCAL_SESSION_COOKIE}=${localAuth.createLocalSession(localAuth.LOCAL_USERS[0])}`;
  const verifier = policy.opaqueToken(),
    state = policy.opaqueToken();
  const authUrl = `${base}/api/app-auth/authorize?${new URLSearchParams({ projectId: String(first._id), redirect_uri: callback("bump"), state, code_challenge: policy.pkceChallenge(verifier), code_challenge_method: "S256" })}`;
  assert.equal((await fetch(authUrl, { redirect: "manual" })).status, 302);
  const consent = await fetch(authUrl, { headers: { Cookie: cookie } });
  assert.equal(consent.status, 200);
  const consentToken = (await consent.text()).match(
    /name="request" value="([\w-]+)"/,
  )[1];
  const consentResponse = await fetch(`${base}/api/app-auth/consent`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      Origin: policy.platformOrigin(),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ request: consentToken, decision: "allow" }),
  });
  assert.equal(consentResponse.status, 303);
  const grant = new URL(consentResponse.headers.get("location"));
  assert.equal(grant.searchParams.get("state"), state);
  const exchangeUrl = `${base}/api/app-auth/token?${new URLSearchParams({ projectId: String(first._id), redirect_uri: callback("bump") })}`;
  async function exchange(v) {
    return fetch(exchangeUrl, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({
        code: grant.searchParams.get("code"),
        code_verifier: v,
      }),
    });
  }
  assert.equal((await exchange(policy.opaqueToken())).status, 400);
  const exchangeResponse = await exchange(verifier);
  assert.equal(exchangeResponse.status, 200);
  const bump = await exchangeResponse.json();
  assert.deepEqual(bump.user.methods, ["bump"]);
  assert.equal((await exchange(verifier)).status, 400);
  assert.equal((await account("session", {}, bump.token)).status, 200);
  pass("Bump consent, PKCE exchange, native app session and replay rejection");
  // Exercise the actual Google callback with stubbed provider HTTP, never a real Google account.
  process.env.APP_AUTH_GOOGLE_CLIENT_ID = "integration-test-client";
  process.env.APP_AUTH_GOOGLE_CLIENT_SECRET = "integration-test-secret";
  const googleVerifier = policy.opaqueToken(),
    googleState = policy.opaqueToken();
  const kickoff = await fetch(
    `${base}/api/app-auth/google?${new URLSearchParams({ projectId: String(first._id), redirect_uri: callback("google"), state: googleState, code_challenge: policy.pkceChallenge(googleVerifier), code_challenge_method: "S256" })}`,
    { redirect: "manual" },
  );
  assert.equal(kickoff.status, 302);
  const providerUrl = new URL(kickoff.headers.get("location"));
  assert.equal(providerUrl.origin, "https://accounts.google.com");
  assert.equal(
    providerUrl.searchParams.get("redirect_uri"),
    policy.googleCallbackUri(),
  );
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url) === "https://oauth2.googleapis.com/token") {
      assert.equal(
        policy.pkceChallenge(options.body.get("code_verifier")),
        providerUrl.searchParams.get("code_challenge"),
      );
      providerCalls++;
      return Response.json({ access_token: "test-provider-token" });
    }
    if (String(url) === "https://openidconnect.googleapis.com/v1/userinfo") {
      assert.equal(options.headers.Authorization, "Bearer test-provider-token");
      providerCalls++;
      return Response.json({
        sub: "google-route-user",
        email: "google-route@example.test",
        email_verified: true,
        name: "Google route user",
      });
    }
    return originalFetch(url, options);
  };
  try {
    const returned = await fetch(
      `${base}/api/app-auth/google/callback?${new URLSearchParams({ state: providerUrl.searchParams.get("state"), code: "test-provider-code" })}`,
      { redirect: "manual" },
    );
    assert.equal(returned.status, 302);
    assert.equal(providerCalls, 2);
    const googleGrant = new URL(returned.headers.get("location"));
    assert.equal(googleGrant.searchParams.get("state"), googleState);
    assert.equal(googleGrant.toString().includes("test-provider-token"), false);
    const accepted = await fetch(
      `${base}/api/app-auth/token?${new URLSearchParams({ projectId: String(first._id), redirect_uri: callback("google") })}`,
      {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          code: googleGrant.searchParams.get("code"),
          code_verifier: googleVerifier,
        }),
      },
    );
    assert.equal(accepted.status, 200);
    const googleSession = await accepted.json();
    assert.deepEqual(googleSession.user.methods, ["google"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
  pass(
    "Google broker PKCE, verified profile and native exchange (provider HTTP stubbed)",
  );
  if (process.env.BUMP_TEST_AUTH_POPUP_BROWSER === "true") {
    const unpublished = await project("unpublished-popup");
    unpublished.publishedUrl = undefined;
    await unpublished.save();
    await AppAuthSettings.create({ projectId: unpublished._id, methods: ["bump", "google"] });
    const { testPreviewPopup } = await import("./test-preview-auth-popup.mjs");
    await testPreviewPopup({ app, base, projectId: String(unpublished._id), cookie, policy });
    pass("Unpublished embedded preview completes Google and Bump sign-in in the original frame (Google identity simulated)");
  }
  const identity = {
    subject: "google-test-identity",
    email: "google@example.test",
    name: "Google visitor",
  };
  const google = await accounts.socialUser(
    String(first._id),
    "google",
    identity,
    true,
  );
  assert.equal(
    String(
      (await accounts.socialUser(String(first._id), "google", identity, false))
        ._id,
    ),
    String(google._id),
  );
  await assert.rejects(
    accounts.socialUser(
      String(first._id),
      "google",
      { ...identity, subject: "unrelated", email },
      true,
    ),
  );
  await assert.rejects(
    accounts.socialUser(
      String(first._id),
      "google",
      { ...identity, subject: "new", email: "new@example.test" },
      false,
    ),
  );
  await AppAuthSettings.updateOne(
    { projectId: first._id },
    { signupEnabled: false },
  );
  assert.equal(
    (
      await account("signup", {
        email: "closed@example.test",
        password,
        callback: callback("verify"),
      })
    ).status,
    400,
  );
  pass(
    "Social identity isolation, no implicit email linking and closed signup",
  );
  // The provider HTTP and consent routes above verify and issue one-use codes.
  // Supply equivalent broker-issued fixtures here to exercise the native link/exchange boundary.
  async function providerExchange(method, subject, providerEmail, verifier, linkTicket, bearer) {
    const code = policy.opaqueToken();
    await AppAuthRequest.create({
      projectId: first._id, tokenHash: policy.tokenHash(code), phase: method === "bump" ? "code" : "google-code",
      callback: callback(method), challenge: policy.pkceChallenge(verifier), email: providerEmail, subject,
      expiresAt: new Date(Date.now() + 60000),
    });
    return fetch(`${base}/api/app-auth/token?${new URLSearchParams({ projectId: String(first._id), redirect_uri: callback(method) })}`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify({ code, code_verifier: verifier, linkTicket }),
    });
  }
  const linkedSubjects = { google: "link-qa-google", bump: "link-qa-bump" };
  const linkUser = await AppUser.findOne({ projectId: first._id, email });
  let linkSession = await accounts.createSession(linkUser);
  for (const method of ["google", "bump"]) {
    const linkVerifier = policy.opaqueToken();
    const fields = { method, challenge: policy.pkceChallenge(linkVerifier), callback: callback(method) };
    const start = async () => {
      const response = await account("begin_provider_link", fields, linkSession.token);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body.linkTicket;
    };
    assert.equal((await account("begin_provider_link", fields)).status, 401);
    const oldLogin = await accounts.createSession(await AppUser.findOne({ projectId: first._id, email }));
    await AppSession.updateOne({ projectId: first._id, tokenHash: policy.tokenHash(oldLogin.token) }, { $set: { authenticatedAt: new Date(Date.now() - 7200000) } });
    assert.match((await account("begin_provider_link", fields, oldLogin.token)).body.error, /Sign in again/);
    const ticket = await start();
    const secondSession = await accounts.createSession(await AppUser.findOne({ projectId: first._id, email }));
    assert.equal((await providerExchange(method, linkedSubjects[method], email, linkVerifier, ticket, secondSession.token)).status, 400);
    assert.equal((await providerExchange(method, linkedSubjects[method], "other@example.test", linkVerifier, await start(), linkSession.token)).status, 400);
    const taken = method === "google" ? identity.subject : localAuth.LOCAL_USERS[0].sub;
    assert.equal((await providerExchange(method, taken, email, linkVerifier, await start(), linkSession.token)).status, 400);
    const staleSession = linkSession;
    const accepted = await providerExchange(method, linkedSubjects[method], email, linkVerifier, ticket, staleSession.token);
    linkSession = await accepted.json();
    assert.equal(accepted.status, 200, JSON.stringify(linkSession));
    assert.equal(linkSession.user.id, String(linkUser._id));
    assert.ok(linkSession.user.methods.includes(method));
    assert.equal((await account("session", {}, staleSession.token)).status, 401);
    assert.equal((await providerExchange(method, linkedSubjects[method], email, linkVerifier, ticket, linkSession.token)).status, 400);
    assert.equal((await account("begin_provider_link", fields, linkSession.token)).status, 400);
  }
  assert.deepEqual(linkSession.user.methods, ["email", "google", "bump"]);
  pass("Both provider links retain the verified account while signup is closed and reject wrong sessions, emails, duplicate subjects and replay");
  await AppAuthSettings.updateOne(
    { projectId: first._id },
    { signupEnabled: true },
  );
  const reclaimedEmail = "pre-registered@example.test";
  await account("signup", {
    email: reclaimedEmail,
    password,
    callback: callback("verify"),
  });
  const oldVerification = await emailToken(reclaimedEmail, "verify");
  await account("signup", {
    email: reclaimedEmail,
    password: `${password}owner`,
    name: "Actual owner",
    callback: callback("verify"),
  });
  const ownerVerification = await emailToken(reclaimedEmail, "verify");
  assert.equal(
    (await account("verify", { token: ownerVerification })).status,
    200,
  );
  assert.equal(
    (await account("login", { email: reclaimedEmail, password })).status,
    401,
  );
  assert.equal(
    (await account("verify", { token: oldVerification })).status,
    400,
  );
  assert.equal(
    (
      await account("login", {
        email: reclaimedEmail,
        password: `${password}owner`,
      })
    ).status,
    200,
  );
  pass(
    "Email activation uses the verified signup password and invalidates earlier attempts",
  );
  {
    const { accountPolicy } = await import(
      "../server/services/app-auth/settings.ts"
    );
    const config = (
      await manage("/settings", "GET", undefined, "owner", second)
    ).body;
    const strict = {
      ...accountPolicy(),
      passwordMinLength: 14,
      requireUppercase: true,
      requireNumber: true,
      emailLinkMinutes: 5,
      emailSendsPerHour: 1,
    };
    const settingsInput = {
      methods: ["email", "bump", "google"],
      signupEnabled: true,
      expectedRevision: config.configRevision,
      accountPolicy: strict,
    };
    assert.equal(
      (await manage("/settings", "PATCH", settingsInput, "owner", second))
        .status,
      200,
    );
    assert.equal(
      (await manage("/settings", "PATCH", settingsInput, "owner", second))
        .status,
      409,
    );
    assert.equal(
      (
        await manage(
          "/settings",
          "PATCH",
          {
            ...settingsInput,
            expectedRevision: config.configRevision + 1,
            accountPolicy: { ...strict, emailLinkMinutes: 0 },
          },
          "owner",
          second,
        )
      ).status,
      400,
    );
    const securityEmail = "security@example.test";
    assert.equal(
      (
        await manage(
          "",
          "POST",
          {
            mode: "create",
            email: securityEmail,
            password: "longbutlowercaseonly",
          },
          "owner",
          second,
        )
      ).status,
      400,
    );
    const created = await manage(
      "",
      "POST",
      { mode: "create", email: securityEmail, password },
      "owner",
      second,
    );
    assert.equal(created.status, 201);
    const login = await account(
      "login",
      { email: securityEmail, password },
      undefined,
      second,
    );
    assert.equal(login.status, 200);
    assert.equal(
      (
        await account(
          "change_password",
          { password: `${password}changed`, currentPassword: "wrong" },
          login.body.token,
          second,
        )
      ).status,
      400,
    );
    const changed = await account(
      "change_password",
      { password: `${password}changed`, currentPassword: password },
      login.body.token,
      second,
    );
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal(
      (await account("session", {}, login.body.token, second)).status,
      401,
    );
    await AppSession.updateOne(
      {
        projectId: second._id,
        tokenHash: policy.tokenHash(changed.body.token),
      },
      { $set: { authenticatedAt: new Date(Date.now() - 60 * 60_000) } },
    );
    assert.equal(
      (
        await account(
          "change_password",
          { password, currentPassword: `${password}changed` },
          changed.body.token,
          second,
        )
      ).status,
      401,
    );
    // A stale session left behind by interrupted cleanup is still rejected by revision fencing.
    const record = await AppUser.findOne({
      projectId: second._id,
      email: securityEmail,
    });
    await AppUser.updateOne(
      { projectId: second._id, _id: record._id },
      { $set: { credentialRevision: record.credentialRevision + 1 } },
    );
    assert.equal(
      (await account("session", {}, changed.body.token, second)).status,
      401,
    );
    const destination = `${new URL(second.publishedUrl).origin}/?bump_auth=reset`;
    await account(
      "forgot",
      { email: securityEmail, callback: destination },
      undefined,
      second,
    );
    const pending = await AppAuthRequest.findOne({
      projectId: second._id,
      userId: record._id,
      phase: "reset",
    });
    assert.ok(new Date(pending.expiresAt).getTime() - Date.now() <= 5 * 60_000);
    assert.equal(
      await AppDevMail.countDocuments({
        projectId: second._id,
        recipient: securityEmail,
      }),
      1,
    );
    await account(
      "forgot",
      { email: securityEmail, callback: destination },
      undefined,
      second,
    );
    assert.equal(
      await AppDevMail.countDocuments({
        projectId: second._id,
        recipient: securityEmail,
      }),
      1,
    );
    const detail = (
      await manage(`/${record._id}`, "GET", undefined, "owner", second)
    ).body.user;
    assert.ok(detail.confirmationSentAt);
    pass(
      "Versioned auth policy, password requirements/current password/recent login, stale-session fencing and shared email budgets",
    );
  }
  {
    const current = (await manage("/settings")).body;
    const policyInput = {
      ...current.accountPolicy,
      emailDelivery: "code",
      emailOtpDigits: 8,
    };
    assert.equal(
      (
        await manage("/settings", "PATCH", {
          methods: current.methods,
          signupEnabled: true,
          accountPolicy: policyInput,
          expectedRevision: current.configRevision,
        })
      ).status,
      200,
    );
    async function otpSignup(address) {
      assert.equal(
        (
          await account("signup", {
            email: address,
            password,
            callback: callback("verify"),
          })
        ).status,
        200,
      );
      const mail = await AppDevMail.findOne({
        projectId: first._id,
        recipient: address,
      }).sort({ createdAt: -1 });
      const url = new URL(mail.text.match(/http[^\s]+/)[0]),
        code = mail.text.match(/Your code: (\d{8})/)[1];
      assert.equal(url.searchParams.get("code_mode"), "1");
      return { token: url.searchParams.get("token"), code };
    }
    const proof = await otpSignup("numeric-proof@example.test");
    const bad =
      proof.code[0] === "0"
        ? `1${proof.code.slice(1)}`
        : `0${proof.code.slice(1)}`;
    assert.equal((await account("verify", { token: proof.token })).status, 400);
    assert.equal(
      (await account("verify", { token: proof.token, code: bad })).status,
      400,
    );
    assert.equal(
      (await account("verify", proof, undefined, second)).status,
      400,
    );
    const pending = await AppAuthRequest.findOne({
      projectId: first._id,
      tokenHash: policy.tokenHash(proof.token),
    }).select("+otpHash");
    assert.ok(pending.otpHash.startsWith("scrypt1:"));
    assert.equal(pending.otpHash.includes(proof.code), false);
    assert.equal((await account("verify", proof)).status, 200);
    assert.equal((await account("verify", proof)).status, 400);
    const exhausted = await otpSignup("numeric-attempt-budget@example.test"),
      incorrect =
        exhausted.code[0] === "0"
          ? `1${exhausted.code.slice(1)}`
          : `0${exhausted.code.slice(1)}`;
    for (let index = 0; index < 5; index++)
      assert.equal(
        (await account("verify", { token: exhausted.token, code: incorrect }))
          .status,
        400,
      );
    assert.equal((await account("verify", exhausted)).status, 400);
    pass(
      "Actual numeric email proof, salted flow-bound hashes, one-use/cross-project enforcement and replica-safe attempt budgets",
    );
    const emailLogin = await account("login", {
      email: "numeric-proof@example.test",
      password,
    });
    assert.equal(emailLogin.status, 200);
    const newAddress = "changed-numeric-proof@example.test";
    assert.equal(
      (
        await account(
          "change_email",
          {
            email: newAddress,
            currentPassword: "wrong",
            callback: callback("email_change_new"),
          },
          emailLogin.body.token,
        )
      ).status,
      400,
    );
    const requested = await account(
      "change_email",
      {
        email: newAddress,
        currentPassword: password,
        callback: callback("email_change_new"),
      },
      emailLogin.body.token,
    );
    assert.equal(requested.status, 200, JSON.stringify(requested.body));
    async function changeProof(address, phase) {
      const mail = await AppDevMail.findOne({
        projectId: first._id,
        recipient: address,
      }).sort({ createdAt: -1 });
      const url = new URL(mail.text.match(/http[^\s]+/)[0]);
      assert.equal(url.searchParams.get("bump_auth"), phase);
      return {
        token: url.searchParams.get("token"),
        code: mail.text.match(/Your code: (\d{8})/)[1],
      };
    }
    const newProof = await changeProof(newAddress, "email_change_new"),
      oldProof = await changeProof(
        "numeric-proof@example.test",
        "email_change_old",
      );
    assert.equal(
      (await account("email_change_new", newProof, undefined, second)).status,
      400,
    );
    const partial = await account("email_change_new", newProof);
    assert.equal(partial.body.completed, false);
    assert.ok(
      await AppUser.findOne({
        projectId: first._id,
        email: "numeric-proof@example.test",
      }),
    );
    assert.equal(
      await AppUser.findOne({ projectId: first._id, email: newAddress }),
      null,
    );
    assert.equal(
      (await account("email_change_old", oldProof)).body.completed,
      true,
    );
    assert.equal((await account("email_change_old", oldProof)).status, 400);
    assert.equal(
      (await account("session", {}, emailLogin.body.token)).status,
      401,
    );
    assert.equal(
      (
        await account("login", {
          email: "numeric-proof@example.test",
          password,
        })
      ).status,
      401,
    );
    const changedLogin = await account("login", {
      email: newAddress,
      password,
    });
    assert.equal(changedLogin.status, 200);
    await account(
      "change_email",
      {
        email: "revoked-change@example.test",
        currentPassword: password,
        callback: callback("email_change_new"),
      },
      changedLogin.body.token,
    );
    const revokedProof = await changeProof(
      "revoked-change@example.test",
      "email_change_new",
    );
    const changedUser = await AppUser.findOne({
      projectId: first._id,
      email: newAddress,
    });
    await manage(`/${changedUser._id}/revoke-sessions`, "POST", {});
    assert.equal((await account("email_change_new", revokedProof)).status, 400);
    pass(
      "Email changes require fresh/current credentials, both inbox proofs, one-use grants and session/grant revocation",
    );
    const confirmConfig = (await manage("/settings")).body;
    await manage("/settings", "PATCH", {
      methods: confirmConfig.methods,
      signupEnabled: true,
      accountPolicy: { emailConfirmationRequired: false },
      expectedRevision: confirmConfig.configRevision,
    });
    const unconfirmedAddress = "no-confirmation-required@example.test";
    const unconfirmed = await account("signup", {
      email: unconfirmedAddress,
      password,
      callback: callback("verify"),
    });
    assert.equal(unconfirmed.status, 200);
    assert.equal(unconfirmed.body.user.verified, false);
    assert.ok(unconfirmed.body.token);
    assert.equal(
      await AppDevMail.countDocuments({
        projectId: first._id,
        recipient: unconfirmedAddress,
      }),
      0,
    );
    assert.equal(
      (await account("session", {}, unconfirmed.body.token)).status,
      200,
    );
    const contact = await account(
      "verify_current_email",
      { callback: callback("verify_current") },
      unconfirmed.body.token,
    );
    assert.equal(contact.status, 200);
    const verificationMail = await AppDevMail.findOne({
        projectId: first._id,
        recipient: unconfirmedAddress,
      }).sort({ createdAt: -1 }),
      verificationUrl = new URL(verificationMail.text.match(/http[^\s]+/)[0]);
    const currentProof = {
      token: verificationUrl.searchParams.get("token"),
      code: verificationMail.text.match(/Your code: (\d{8})/)[1],
    };
    const beforeRequire = (await manage("/settings")).body;
    await manage("/settings", "PATCH", {
      methods: beforeRequire.methods,
      signupEnabled: true,
      accountPolicy: { emailConfirmationRequired: true },
      expectedRevision: beforeRequire.configRevision,
    });
    assert.equal(
      (await account("session", {}, unconfirmed.body.token)).status,
      401,
    );
    assert.equal(
      (await account("login", { email: unconfirmedAddress, password })).status,
      401,
    );
    const confirmedContact = await account("verify_current", currentProof);
    assert.equal(confirmedContact.status, 200);
    assert.equal(confirmedContact.body.completed, true);
    assert.equal(confirmedContact.body.token, undefined);
    assert.equal((await account("verify_current", currentProof)).status, 400);
    assert.equal(
      (await account("login", { email: unconfirmedAddress, password })).status,
      200,
    );
    pass(
      "Optional signup confirmation preserves unverified status; policy changes revoke unverified access and address proof grants no new session",
    );
    const providerEmail = "unverified-provider-address@example.test";
    const providerUser = await accounts.socialUser(
      String(first._id),
      "microsoft",
      {
        subject: "isolated-unverified-provider-subject",
        email: providerEmail,
        name: "Provider identity",
        emailVerified: false,
      },
      true,
    );
    await account("signup", {
      email: providerEmail,
      password,
      callback: callback("verify"),
    });
    assert.equal(
      await AppDevMail.countDocuments({
        projectId: first._id,
        recipient: providerEmail,
      }),
      0,
    );
    assert.deepEqual(
      (await AppUser.findOne({ projectId: first._id, _id: providerUser._id }))
        .methods,
      ["microsoft"],
    );
    const providerSession = await accounts.createSession(providerUser);
    await account(
      "verify_current_email",
      { callback: callback("verify_current") },
      providerSession.token,
    );
    const providerMail = await AppDevMail.findOne({
        projectId: first._id,
        recipient: providerEmail,
      }).sort({ createdAt: -1 }),
      providerUrl = new URL(providerMail.text.match(/http[^\s]+/)[0]);
    const providerProof = await account("verify_current", {
      token: providerUrl.searchParams.get("token"),
      code: providerMail.text.match(/Your code: (\d{8})/)[1],
    });
    assert.equal(providerProof.status, 200);
    assert.equal(providerProof.body.token, undefined);
    assert.equal(
      (await account("login", { email: providerEmail, password })).status,
      401,
    );
    assert.deepEqual(
      (await AppUser.findOne({ projectId: first._id, _id: providerUser._id }))
        .methods,
      ["microsoft"],
    );
    pass(
      "An unverified provider email cannot be claimed by public signup; contact proof never implicitly links a password or signs in",
    );
  }
  if (postgresMode) {
    const { applyDatabaseMigration, getDatabaseSchema } = await import(
      "../server/services/app-database/schema.ts"
    );
    const { runtimeQuery } = await import(
      "../server/services/app-database/runtime.ts"
    );
    const { createProjectBackup, restoreProjectBackup, exportProjectData } =
      await import("../server/services/app-database/backups.ts");
    const { manageAppUsers } = await import(
      "../server/services/app-auth/management.ts"
    );
    const projectId = String(first._id),
      user = await AppUser.findOne({ projectId, email });
    {
      const unfinished = await project("unfinished-native-data");
      const unfinishedId = String(unfinished._id);
      postgresProjects.push(unfinishedId);
      const { ensureProjectBackend } = await import(
        "../server/services/app-database/service.ts"
      );
      const { AppDatabaseBinding } = await import(
        "../server/models/AppDatabase.mongoose.ts"
      );
      const { createAppDatabaseTools } = await import(
        "../server/tools/AppDatabaseTools.ts"
      );
      const { prepareAppBackendBuild, verifyBackendManifest } = await import(
        "../server/services/app-database/source.ts"
      );
      await ensureProjectBackend(unfinishedId);
      await AppDatabaseBinding.updateOne(
        { projectId: unfinishedId },
        { $set: { maintenanceAfter: new Date(Date.now() + 86400000) } },
      );
      const noIntegration = {
        listFiles: async () => [],
        readFile: async () => {
          throw Error("Unexpected read");
        },
        writeFile: async () => {},
      };
      assert.equal(
        await prepareAppBackendBuild(
          String(unfinished.aiProjectId),
          noIntegration,
          unfinishedId,
        ),
        null,
      );
      const unfinishedTools = createAppDatabaseTools(
        `project-${unfinished.aiProjectId}`,
        "local|owner",
      );
      await assert.rejects(
        unfinishedTools
          .find((t) => t.name === "plan_app_database_access")
          .execute({
            expectedRevision: 0,
            purpose:
              "Requested persistent entries must not be declared complete without tables",
            tables: [
              {
                name: "entries",
                access: "private",
                columns: [{ name: "id", type: "uuid", nullable: false }],
              },
            ],
            expectations: [],
            context:{audiences:[{table:'entries',audience:'owner',reason:'Entries belong only to their native author.'}],stateChecks:[]},
          }),
      );
      assert.equal(
        (await AppDatabaseBinding.findOne({ projectId: unfinishedId }))
          .databaseRequired,
        true,
      );
      await assert.rejects(
        prepareAppBackendBuild(
          String(unfinished.aiProjectId),
          noIntegration,
          unfinishedId,
        ),
        (e) => e.code === "APP_DATABASE_REBUILD_REQUIRED",
      );
      await assert.rejects(
        verifyBackendManifest(
          {
            version: 1,
            projectId: unfinishedId,
            origin: policy.platformOrigin(),
            schema: await getDatabaseSchema(unfinishedId),
          },
          unfinishedId,
        ),
        (e) => e.code === "APP_DATABASE_SETUP_REQUIRED",
      );
      assert.equal(
        (
          await unfinishedTools
            .find((t) => t.name === "verify_app_backend")
            .execute({})
        ).verification.readyForBuild,
        false,
      );
      pass(
        "Auth-only apps remain valid; failed database planning blocks missing integration, empty schema and false build readiness",
      );
    }
    await applyDatabaseMigration(
      projectId,
      [
        {
          name: "notes",
          access: "private",
          columns: [{ name: "content", type: "text", nullable: false }],
        },
        {
          name: "announcements",
          access: "public_read",
          columns: [{ name: "title", type: "text", nullable: false }],
        },
      ],
      0,
    );
    const nativeLogin = await account("login", {
      email,
      password: `${password}new`,
    });
    assert.equal(nativeLogin.status, 200);
    const otherUser = await AppUser.findOne({
      projectId,
      email: reclaimedEmail,
    });
    const otherLogin = await accounts.createSession(otherUser);
    const dataCall = async (
      query,
      token,
      item = first,
      requestOrigin = new URL(item.publishedUrl).origin,
    ) => {
      const response = await fetch(`${base}/api/app-data/${item._id}`, {
        method: "POST",
        headers: {
          Origin: requestOrigin,
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(query),
      });
      return { status: response.status, body: await response.json() };
    };
    const httpRow = await dataCall(
      {
        table: "notes",
        action: "insert",
        values: { content: "Native session HTTP" },
      },
      nativeLogin.body.token,
    );
    assert.equal(httpRow.status, 200);
    assert.equal(httpRow.body.rows[0].user_id, String(user._id));
    const httpId = httpRow.body.rows[0].id;
    for (const [method, subject] of Object.entries(linkedSubjects)) {
      const login = await providerExchange(method, subject, email, policy.opaqueToken());
      assert.equal(login.status, 200);
      const session = await login.json();
      assert.equal(session.user.id, nativeLogin.body.user.id);
      const notes = await dataCall({ table: "notes", action: "select" }, session.token);
      assert.equal(notes.body.rows[0].id, httpId);
    }
    pass("Password, linked Google and linked Bump AI sessions read the same private PostgreSQL row");
    assert.equal(
      (
        await dataCall(
          { table: "notes", action: "select" },
          nativeLogin.body.token,
        )
      ).body.rows.length,
      1,
    );
    assert.equal(
      (await dataCall({ table: "notes", action: "select" }, otherLogin.token))
        .body.rows.length,
      0,
    );
    assert.equal(
      (await dataCall({ table: "notes", action: "select" })).body.rows.length,
      0,
    );
    assert.equal(
      (
        await dataCall(
          {
            table: "notes",
            action: "update",
            filters: { id: httpId },
            values: { content: "Not mine" },
          },
          otherLogin.token,
        )
      ).body.rowCount,
      0,
    );
    assert.equal(
      (
        await dataCall(
          { table: "notes", action: "select" },
          nativeLogin.body.token,
          second,
        )
      ).status,
      401,
    );
    assert.notEqual(
      (
        await dataCall(
          { table: "notes", action: "select" },
          nativeLogin.body.token,
          first,
          "https://attacker.example",
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await dataCall(
          { table: "notes", action: "delete", filters: { id: httpId } },
          nativeLogin.body.token,
        )
      ).body.rowCount,
      1,
    );
    pass(
      "Native sessions authorize HTTP data CRUD with exact origins, two-user RLS and cross-project token rejection",
    );
    const { testNativeDataUpgrades } = await import(
      "./test-database-native-upgrades.mjs"
    );
    await testNativeDataUpgrades({
      dataCall,
      userToken: nativeLogin.body.token,
      otherToken: otherLogin.token,
      first,
      second,
      base,
      pass,
    });
    await applyDatabaseMigration(
      projectId,
      [
        {
          name: "account_refs",
          access: "private",
          columns: [
            { name: "label", type: "text", nullable: false },
            {
              name: "subject_id",
              type: "text",
              nullable: true,
              accountReference: true,
            },
          ],
        },
      ],
      (await getDatabaseSchema(projectId)).revision,
    );
    const disposableAccount = await AppUser.create({
      projectId,
      email: "nullable-reference@example.test",
      methods: ["bump"],
      emailVerifiedAt: new Date(),
    });
    const linkedAccountRow = await runtimeQuery(
      projectId,
      {
        table: "account_refs",
        action: "insert",
        values: {
          label: "Deleted account link",
          subject_id: String(disposableAccount._id),
        },
      },
      { id: String(user._id) },
    );
    await AppUser.deleteOne({ projectId, _id: disposableAccount._id });
    assert.equal(
      (
        await runtimeQuery(
          projectId,
          {
            table: "account_refs",
            action: "select",
            filters: { id: linkedAccountRow.rows[0].id },
          },
          { id: String(user._id) },
        )
      ).rows[0].subject_id,
      null,
    );
    const preservedAccountReference = await runtimeQuery(
      projectId,
      {
        table: "account_refs",
        action: "insert",
        values: {
          label: "Preserved native account link",
          subject_id: String(user._id),
        },
      },
      { id: String(user._id) },
    );
    await assert.rejects(
      runtimeQuery(
        projectId,
        {
          table: "account_refs",
          action: "insert",
          values: {
            label: "Foreign account",
            subject_id: randomBytes(12).toString("hex"),
          },
        },
        { id: String(user._id) },
      ),
      (e) => e.code === "23503",
    );
    pass(
      "Actual native-account foreign keys reject nonexistent IDs and set deleted account links to null while preserving application records",
    );
    await runtimeQuery(
      projectId,
      {
        table: "announcements",
        action: "insert",
        values: { title: "Public data" },
      },
      { id: String(user._id) },
    );
    const isolatedOrigin = "http://127.0.0.1:5174";
    const preflight = await fetch(`${base}/api/app-data/${projectId}`, {
      method: "OPTIONS",
      headers: {
        Origin: isolatedOrigin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    assert.equal(preflight.status, 204);
    const publicRead = await dataCall(
      { table: "announcements", action: "select" },
      undefined,
      first,
      isolatedOrigin,
    );
    assert.equal(publicRead.status, 200);
    assert.equal(publicRead.body.rows[0].title, "Public data");
    for (const query of [
      { table: "notes", action: "select" },
      {
        table: "announcements",
        action: "insert",
        values: { title: "Not allowed" },
      },
    ])
      assert.equal(
        (await dataCall(query, undefined, first, isolatedOrigin)).status,
        403,
      );
    assert.equal(
      (
        await dataCall(
          { table: "announcements", action: "select" },
          nativeLogin.body.token,
          first,
          isolatedOrigin,
        )
      ).status,
      403,
    );
    pass(
      "Isolated build browsers can read explicitly public tables, while private reads, identities and writes still require the app origin",
    );
    const settingsResult = await manage("/settings", "PATCH", {
      methods: ["email", "bump"],
      signupEnabled: true,
    });
    assert.equal(settingsResult.status, 200);
    assert.match(
      settingsResult.body.intent.prompt,
      /Remove the Google sign-in button from my app/,
    );
    const intentPath = `/settings/intent/${settingsResult.body.intent.id}/claim`;
    assert.equal((await manage(intentPath, "POST", {})).status, 200);
    assert.notEqual((await manage(intentPath, "POST", {})).status, 200);
    assert.equal(
      (await manage("/settings")).body.intent.id,
      settingsResult.body.intent.id,
    );
    pass(
      "Provider changes persist their exact UI prompt and suppress duplicate dispatch across requests",
    );
    const detail = await manage(`/${user._id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.user.id, String(user._id));
    assert.ok(
      detail.body.user.providers.some(
        (provider) => provider.method === "email" && provider.linked,
      ),
    );
    for (const field of [
      "passwordHash",
      "tokenHash",
      "googleSubject",
      "bumpSubject",
      "verifier",
      "nonce",
    ])
      assert.equal(JSON.stringify(detail.body).includes(field), false);
    assert.equal(
      (await manage(`/${user._id}`, "GET", undefined, "viewer")).status,
      403,
    );
    assert.equal((await manage("?perPage=10")).body.perPage, 10);
    assert.equal((await manage("?perPage=11")).status, 400);
    pass(
      "Safe account detail, scoped provider states, authorization and selectable user pagination",
    );
    const editor = await import("../server/services/app-database/editor.ts");
    const constant = await editor.runEditorQuery(projectId, "local|owner", {
      id: randomUUID(),
      sql: "SELECT 1 AS ready",
      mode: "read",
    });
    assert.equal(constant.rows[0].ready, 1);
    const mutationId = randomUUID();
    await assert.rejects(
      editor.runEditorQuery(projectId, "local|owner", {
        id: mutationId,
        sql: "DELETE FROM app.notes WHERE content=$1",
        parameters: ["not present"],
        mode: "write",
        expectedAffectedRows: 0,
      }),
    );
    const editorWrite = {
      id: mutationId,
      sql: "DELETE FROM app.notes WHERE content=$1",
      parameters: ["not present"],
      mode: "write",
      expectedAffectedRows: 0,
      confirmed: true,
    };
    const writeReview = await editor.reviewEditorQuery(
      projectId,
      "local|owner",
      editorWrite,
    );
    await assert.rejects(
      editor.runEditorQuery(projectId, "local|owner", editorWrite),
    );
    await assert.rejects(
      editor.runEditorQuery(projectId, "local|other", {
        ...editorWrite,
        reviewToken: writeReview.token,
      }),
    );
    await assert.rejects(
      editor.runEditorQuery(projectId, "local|owner", {
        ...editorWrite,
        parameters: ["changed input"],
        reviewToken: writeReview.token,
      }),
    );
    await editor.runEditorQuery(projectId, "local|owner", {
      ...editorWrite,
      reviewToken: writeReview.token,
    });
    const { withProjectTransaction, createDatabaseControlClient } =
      await import("../server/services/app-database/postgres.ts");
    await applyDatabaseMigration(
      projectId,
      [
        {
          name: "editor_load",
          access: "private",
          columns: [{ name: "value", type: "integer", nullable: false }],
        },
      ],
      (await getDatabaseSchema(projectId)).revision,
    );
    await withProjectTransaction(projectId, "manager", (client) =>
      client.query(
        "INSERT INTO app.editor_load(value,user_id) SELECT n,$1 FROM generate_series(1,32) n",
        [String(user._id)],
      ),
    );
    const longId = randomUUID();
    const running = editor
      .runEditorQuery(projectId, "local|owner", {
        id: longId,
        mode: "read",
        sql: "SELECT count(*) FROM app.editor_load a CROSS JOIN app.editor_load b CROSS JOIN app.editor_load c CROSS JOIN app.editor_load d CROSS JOIN app.editor_load e CROSS JOIN app.editor_load f",
      })
      .then(
        () => null,
        (error) => error,
      );
    const monitor = await createDatabaseControlClient();
    let cancellationStarted;
    await monitor.connect();
    try {
      let observed = false;
      for (let attempt = 0; attempt < 150; attempt++) {
        if (
          (
            await monitor.query(
              "SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND state='active' AND query LIKE 'SELECT * FROM (%'",
              [`bump-editor:${longId}`],
            )
          ).rowCount
        ) {
          observed = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(observed, true);
      assert.equal(
        (
          await editor.cancelEditorQuery(
            String(second._id),
            "local|owner",
            longId,
          )
        ).requested,
        false,
      );
      assert.equal(
        (await editor.cancelEditorQuery(projectId, "other-actor", longId))
          .requested,
        false,
      );
      assert.equal((cancellationStarted = performance.now()) > 0, true);
      const cancellation = await editor.cancelEditorQuery(
        projectId,
        "local|owner",
        longId,
      );
      console.log(
        "Cancellation fixture diagnostics:",
        JSON.stringify(cancellation),
        "requestMs",
        Math.round(performance.now() - cancellationStarted),
      );
      assert.equal(cancellation.requested, true);
      assert.equal(
        cancellation.signalSent,
        true,
        "An active matching PostgreSQL backend must receive a cancel signal.",
      );
    } finally {
      await monitor.end();
      console.log(
        "Cancellation fixture monitorClosedMs",
        Math.round(performance.now() - cancellationStarted),
      );
    }
    const cancelled = await running;
    console.log(
      "Cancellation fixture elapsed/error:",
      Math.round(performance.now() - cancellationStarted),
      cancelled?.code,
    );
    assert.ok(
      performance.now() - cancellationStarted < 1500,
      "Stop must interrupt execution; waiting for the five-second statement timeout is not a passing cancellation test.",
    );
    assert.ok(cancelled);
    assert.equal(cancelled.code, "APP_DATABASE_CANCELLED");
    const history = await editor.editorHistory(projectId);
    assert.equal(
      history.find((item) => item.id === longId).status,
      "cancelled",
    );
    assert.equal(
      history.some(
        (item) => "sql" in item || "parameters" in item || "pid" in item,
      ),
      false,
    );
    pass(
      "Real editor execution, write confirmation, PostgreSQL cancellation and cross-project/actor cancellation denial",
    );
    const repeatMonitor = await createDatabaseControlClient();
    await repeatMonitor.connect();
    try {
      for (let repeat = 0; repeat < 4; repeat++) {
        const repeatId = randomUUID();
        const outcome = editor
          .runEditorQuery(projectId, "local|owner", {
            id: repeatId,
            mode: "read",
            sql: "SELECT count(*) FROM app.editor_load a CROSS JOIN app.editor_load b CROSS JOIN app.editor_load c CROSS JOIN app.editor_load d CROSS JOIN app.editor_load e CROSS JOIN app.editor_load f WHERE a.value > $1",
            parameters: [0],
          })
          .then(
            () => null,
            (error) => error,
          );
        let observed = false;
        for (let attempt = 0; attempt < 150; attempt++) {
          if (
            (
              await repeatMonitor.query(
                "SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND state='active' AND query LIKE 'SELECT * FROM (%'",
                [`bump-editor:${repeatId}`],
              )
            ).rowCount
          ) {
            observed = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.equal(observed, true);
        const began = performance.now();
        const cancellation = await editor.cancelEditorQuery(
          projectId,
          "local|owner",
          repeatId,
        );
        const error = await outcome;
        assert.equal(cancellation.signalSent, true);
        assert.equal(error?.code, "APP_DATABASE_CANCELLED");
        assert.ok(
          performance.now() - began < 1500,
          "Repeated parameterized cursor Stop must interrupt the query before its SQL timeout.",
        );
      }
    } finally {
      await repeatMonitor.end();
    }
    pass(
      "Repeated parameterized cursor cancellation waits for completion across Parse/Bind/Execute without relying on the SQL deadline",
    );
    const editorSchema = await import(
      "../server/services/app-database/editor-schema.ts"
    );
    for (const sql of [
      "CREATE TABLE app.sql_tasks(title text NOT NULL, done boolean)",
      "ALTER TABLE app.sql_tasks ADD COLUMN detail text",
      "CREATE UNIQUE INDEX title_key ON app.sql_tasks(title)",
      "CREATE VIEW app.sql_task_titles AS SELECT title FROM app.sql_tasks",
    ]) {
      const review = await editorSchema.reviewEditorSchema(
        projectId,
        "local|owner",
        { sql },
      );
      const request = {
        id: randomUUID(),
        sql: review.sql,
        reviewToken: review.token,
        confirmed: true,
      };
      await assert.rejects(
        editorSchema.executeEditorSchema(projectId, "local|other", request),
      );
      await assert.rejects(
        editorSchema.executeEditorSchema(
          String(second._id),
          "local|owner",
          request,
        ),
      );
      await assert.rejects(
        editorSchema.executeEditorSchema(projectId, "local|owner", {
          ...request,
          sql: sql + "; SELECT 1",
        }),
      );
      const after = await editorSchema.executeEditorSchema(
        projectId,
        "local|owner",
        request,
      );
      assert.ok(after.tables.every((table) => table.verified));
      await assert.rejects(
        editorSchema.executeEditorSchema(projectId, "local|owner", request),
      );
    }
    pass(
      "Actual managed SQL table/add-column/index/view migrations require an unchanged actor/project-bound review and verify catalog/RLS",
    );
    {
      assert.equal((await account("anonymous")).status, 400);
      const cfg = (await manage("/settings")).body;
      assert.equal(
        (
          await manage("/settings", "PATCH", {
            methods: cfg.methods,
            signupEnabled: true,
            allowAnonymous: true,
            expectedRevision: cfg.configRevision,
          })
        ).status,
        200,
      );
      const guest = await account("anonymous"),
        otherGuest = await account("anonymous");
      assert.equal(guest.status, 200);
      assert.equal(otherGuest.status, 200);
      assert.equal(guest.body.user.isAnonymous, true);
      assert.equal(guest.body.user.email, "");
      assert.notEqual(guest.body.user.id, otherGuest.body.user.id);
      await AppUser.updateOne(
        { projectId, _id: guest.body.user.id },
        { $set: { guestExpiresAt: new Date(Date.now() + 5 * 86400000) } },
      );
      await AppSession.updateOne(
        { projectId, tokenHash: policy.tokenHash(guest.body.token) },
        { $set: { expiresAt: new Date(Date.now() + 4 * 86400000) } },
      );
      assert.equal(
        (await account("session", {}, guest.body.token)).body.user.id,
        guest.body.user.id,
      );
      assert.ok(
        new Date(
          (
            await AppUser.findOne({ projectId, _id: guest.body.user.id })
          ).guestExpiresAt,
        ).getTime() >
          Date.now() + 29 * 86400000,
      );
      assert.equal(
        (await dataCall({ table: "notes", action: "select" }, guest.body.token))
          .body.rows.length,
        0,
      );
      assert.notEqual(
        (
          await dataCall(
            {
              table: "notes",
              action: "insert",
              values: { content: "Guest denied" },
            },
            guest.body.token,
          )
        ).status,
        200,
      );
      const { getDatabaseSchema } = await import(
        "../server/services/app-database/schema.ts"
      );
      const guestTable = {
        name: "guest_notes",
        access: "private",
        allowGuests: true,
        columns: [{ name: "content", type: "text", nullable: false }],
      };
      await applyDatabaseMigration(
        projectId,
        [guestTable],
        (await getDatabaseSchema(projectId)).revision,
      );
      const guestWrite = await dataCall(
        {
          table: "guest_notes",
          action: "insert",
          values: { content: "Retain on verified upgrade" },
        },
        guest.body.token,
      );
      assert.equal(guestWrite.status, 200, JSON.stringify(guestWrite.body));
      assert.equal(guestWrite.body.rows[0].user_id, guest.body.user.id);
      assert.equal(
        (
          await dataCall(
            { table: "guest_notes", action: "select" },
            otherGuest.body.token,
          )
        ).body.rows.length,
        0,
      );
      assert.equal(
        (
          await dataCall(
            { table: "guest_notes", action: "select" },
            otherLogin.token,
          )
        ).body.rows.length,
        0,
      );
      await applyDatabaseMigration(
        projectId,
        [
          {
            name: "guest_notes",
            access: "private",
            columns: [
              ...guestTable.columns,
              { name: "extra", type: "text", nullable: true },
            ],
          },
        ],
        (await getDatabaseSchema(projectId)).revision,
      );
      assert.equal(
        (await getDatabaseSchema(projectId)).tables.find(
          (table) => table.name === "guest_notes",
        ).allowGuests,
        true,
      );
      assert.equal(
        (
          await account(
            "signup",
            { email: reclaimedEmail, password, callback: callback("verify") },
            otherGuest.body.token,
          )
        ).status,
        200,
      );
      assert.equal(
        (await account("session", {}, otherGuest.body.token)).body.user
          .isAnonymous,
        true,
      );
      const upgradedEmail = "guest-upgrade@example.test";
      assert.equal(
        (
          await account(
            "signup",
            { email: upgradedEmail, password, callback: callback("verify") },
            guest.body.token,
          )
        ).status,
        200,
      );
      const mail = await AppDevMail.findOne({
          projectId: first._id,
          recipient: upgradedEmail,
        }).sort({ createdAt: -1 }),
        url = new URL(mail.text.match(/http[^\s]+/)[0]);
      const upgraded = await account("verify", {
        token: url.searchParams.get("token"),
        code: mail.text.match(/Your code: (\d{8})/)[1],
      });
      assert.equal(upgraded.status, 200, JSON.stringify(upgraded.body));
      assert.equal(upgraded.body.user.id, guest.body.user.id);
      assert.equal(upgraded.body.user.isAnonymous, false);
      assert.equal(
        (await account("session", {}, guest.body.token)).status,
        401,
      );
      assert.equal(
        (
          await dataCall(
            { table: "guest_notes", action: "select" },
            upgraded.body.token,
          )
        ).body.rows.length,
        1,
      );
      const latest = (await manage("/settings")).body;
      await manage("/settings", "PATCH", {
        methods: latest.methods,
        signupEnabled: true,
        allowAnonymous: false,
        expectedRevision: latest.configRevision,
      });
      assert.equal(
        (await account("session", {}, otherGuest.body.token)).status,
        401,
      );
      assert.equal(
        (await account("session", {}, upgraded.body.token)).status,
        200,
      );
      pass(
        "Real no-email guest accounts, explicit guest RLS, cross-guest/member isolation, verified stable-UID upgrade and disabling",
      );
    }
    await runtimeQuery(
      projectId,
      {
        table: "notes",
        action: "insert",
        values: { content: "Before backup" },
      },
      { id: String(user._id) },
    );
    const { createAppDatabaseTools } = await import(
      "../server/tools/AppDatabaseTools.ts"
    );
    const tools = createAppDatabaseTools(
      `project-${first.aiProjectId}`,
      "local|owner",
      "database-native-test",
    );
    const queryTool = tools.find((tool) => tool.name === "query_app_database");
    const sharingSchema = await import(
      "../server/services/app-database/schema.ts"
    );
    const sharingBackend = await import(
      "../server/services/app-database/service.ts"
    );
    const accessTables = [
      {
        name: "agent_access_records",
        access: "member_read",
        columns: [{ name: "body", type: "text", nullable: false }],
      },
    ];
    const accessInput = {
      context:{audiences:[{table:'agent_access_records',audience:'members',reason:'All signed-in community members share these records.'}],stateChecks:[]},
      expectedRevision: (await sharingSchema.getDatabaseSchema(projectId))
        .revision,
      purpose:
        "A signed-in community shares records while each author controls their own content.",
      tables: accessTables,
      expectations: [
        {
          table: "agent_access_records",
          actor: "owner",
          action: "select",
          allowed: true,
        },
        {
          table: "agent_access_records",
          actor: "other_member",
          action: "select",
          allowed: true,
        },
        {
          table: "agent_access_records",
          actor: "anonymous",
          action: "select",
          allowed: false,
        },
        {
          table: "agent_access_records",
          actor: "other_member",
          action: "update",
          allowed: false,
        },
      ],
    };
    const accessTool = tools.find((t) => t.name === "plan_app_database_access");
    await assert.rejects(
      accessTool.execute({ ...accessInput, projectId: String(second._id) }),
    );
    await assert.rejects(
      createAppDatabaseTools(`project-${first.aiProjectId}`, "local|intruder")
        .find((t) => t.name === "plan_app_database_access")
        .execute(accessInput),
    );
    await assert.rejects(
      tools
        .find((t) => t.name === "apply_app_database_migration")
        .execute({
          expectedRevision: accessInput.expectedRevision,
          tables: accessTables,
        }),
    );
    const accessPlan = await accessTool.execute(accessInput),
      epoch = (await sharingBackend.requireProjectBackend(projectId)).authEpoch;
    assert.match(accessPlan.planId, /^[a-f0-9-]{36}$/);
    const { applyReviewedDatabaseMigration } = await import(
      "../server/services/app-database/access-plans.ts"
    );
    await assert.rejects(
      applyReviewedDatabaseMigration(
        projectId,
        "local|owner",
        { planId: accessPlan.planId },
        epoch + 1,
      ),
    );
    await applyReviewedDatabaseMigration(
      projectId,
      "local|owner",
      { planId: accessPlan.planId },
      epoch,
    );
    const verifiedAccess = await tools
      .find((t) => t.name === "verify_app_backend")
      .execute({});
    assert.equal(verifiedAccess.verification.accessIntent, "matched");
    assert.equal(
      verifiedAccess.verification.appJourney,
      "not_run_by_this_tool",
    );
    pass(
      "Actual owner-scoped access-planning agent tool, forbidden actor/project overrides, mandatory plans, backend epoch fencing and honest catalog/intent verification",
    );
    const sharingA = await accounts.createSession(
      await AppUser.findOne({ projectId, _id: user._id }),
    );
    const sharingB = await accounts.createSession(
      await AppUser.findOne({ projectId, _id: otherUser._id }),
    );
    const sharedA = await dataCall(
      {
        table: "agent_access_records",
        action: "insert",
        values: { body: "A shared HTTP record" },
      },
      sharingA.token,
    );
    assert.equal(sharedA.status, 200);
    assert.equal(
      (
        await dataCall(
          {
            table: "agent_access_records",
            action: "insert",
            values: { body: "B shared HTTP record" },
          },
          sharingB.token,
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await dataCall(
          { table: "agent_access_records", action: "select" },
          sharingA.token,
        )
      ).body.rows.length,
      2,
    );
    assert.equal(
      (
        await dataCall(
          { table: "agent_access_records", action: "select" },
          sharingB.token,
        )
      ).body.rows.length,
      2,
    );
    assert.equal(
      (await dataCall({ table: "agent_access_records", action: "select" })).body
        .rows.length,
      0,
    );
    assert.equal(
      (
        await dataCall(
          { table: "agent_access_records", action: "select" },
          undefined,
          first,
          "https://unapproved.example.test",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await dataCall(
          { table: "agent_access_records", action: "select" },
          sharingA.token,
          second,
        )
      ).status,
      401,
    );
    assert.equal(
      (
        await dataCall(
          {
            table: "agent_access_records",
            action: "update",
            filters: { id: sharedA.body.rows[0].id },
            values: { body: "Forbidden edit" },
          },
          sharingB.token,
        )
      ).body.rowCount,
      0,
    );
    assert.equal(
      (
        await dataCall(
          {
            table: "agent_access_records",
            action: "delete",
            filters: { id: sharedA.body.rows[0].id },
          },
          sharingB.token,
        )
      ).body.rowCount,
      0,
    );
    assert.equal(
      (
        await dataCall(
          {
            table: "agent_access_records",
            action: "insert",
            values: { body: "Forged owner", user_id: String(user._id) },
          },
          sharingB.token,
        )
      ).status,
      400,
    );
    pass(
      "Actual native-session HTTP shared feed for two members with denied anonymous, wrong-origin, cross-project, other-author mutation and ownership spoofing",
    );
    assert.equal(
      (await queryTool.execute({ sql: "SELECT content FROM app.notes" }))
        .rows[0].content,
      "Before backup",
    );
    const writeTool = tools.find((tool) => tool.name === "mutate_app_database");
    const insertedByAgent = await writeTool.execute(
      {
        sql: "INSERT INTO app.notes(content,user_id) VALUES($1,$2) RETURNING id",
        parameters: ["Agent tool row", String(user._id)],
        expectedAffectedRows: 1,
      },
      { toolCallId: "create-native-test-note" },
    );
    assert.equal(insertedByAgent.rowCount, 1);
    await writeTool.execute(
      {
        sql: "DELETE FROM app.notes WHERE id=$1",
        parameters: [insertedByAgent.rows[0].id],
        expectedAffectedRows: 1,
      },
      { toolCallId: "remove-native-test-note" },
    );
    await assert.rejects(
      queryTool.execute({
        sql: "SELECT * FROM app.notes",
        projectId: String(second._id),
      }),
    );
    await assert.rejects(
      createAppDatabaseTools(`project-${first.aiProjectId}`, "local|intruder")
        .find((tool) => tool.name === "get_app_database_schema")
        .execute({}),
    );
    const listedByAgent = await tools
      .find((tool) => tool.name === "manage_app_users")
      .execute({ action: "list" });
    assert.ok(listedByAgent.users.length);
    assert.equal(JSON.stringify(listedByAgent).includes("scrypt1:"), false);
    const { materializeDatabase, prepareAppBackendBuild } = await import(
      "../server/services/app-database/source.ts"
    );
    const {testPresetAccessEvidence}=await import('./test-preset-access-evidence.mjs');
    await testPresetAccessEvidence(projectId,await sharingSchema.getDatabaseSchema(projectId));
    const sources = new Map();
    const sourceRunner = {
      listFiles: async () => [...sources.keys()],
      readFile: async (_, path) => sources.get(path),
      writeFile: async (_, path, content) => sources.set(path, content),
    };
    await materializeDatabase(
      String(first.aiProjectId),
      projectId,
      sourceRunner,
    );
    assert.equal(
      JSON.parse(sources.get("src/integrations/bump-database/schema.json"))
        .schema.accessReview,
      undefined,
    );
    assert.equal(
      sources
        .get("src/integrations/bump-database/schema.json")
        .includes(accessInput.purpose),
      false,
    );
    assert.equal(
      (
        await prepareAppBackendBuild(
          String(first.aiProjectId),
          sourceRunner,
          projectId,
        )
      ).projectId,
      projectId,
    );
    const maintained = sources.get("src/integrations/bump-database/client.ts");
    sources.set(
      "src/integrations/bump-database/client.ts",
      (
        await (
          await import("node:fs/promises")
        ).readFile(
          new URL(
            "../server/tests/fixtures/database-client-v1.txt",
            import.meta.url,
          ),
          "utf8",
        )
      ).replace(/\r\n/g, "\n"),
    );
    await prepareAppBackendBuild(
      String(first.aiProjectId),
      sourceRunner,
      projectId,
    );
    assert.equal(
      sources.get("src/integrations/bump-database/client.ts"),
      maintained,
    );
    sources.set(
      "src/integrations/bump-database/client.ts",
      (
        await (
          await import("node:fs/promises")
        ).readFile(
          new URL(
            "../server/tests/fixtures/database-client-v2.txt",
            import.meta.url,
          ),
          "utf8",
        )
      ).replace(/\r\n/g, "\n"),
    );
    await prepareAppBackendBuild(
      String(first.aiProjectId),
      sourceRunner,
      projectId,
    );
    assert.equal(
      sources.get("src/integrations/bump-database/client.ts"),
      maintained,
    );
    const capabilities = await tools
      .find((t) => t.name === "get_app_database_capabilities")
      .execute({ topic: "policies" });
    assert.equal(capabilities.topic, "policies");
    assert.equal(
      (
        await tools
          .find((t) => t.name === "get_app_database_schema")
          .execute({ tables: ["notes"] })
      ).schema.tables.length,
      1,
    );
    const typedDefinition = (
      await tools
        .find((t) => t.name === "get_app_database_schema")
        .execute({ tables: ["notes"], format: "migration" })
    ).schema.definitions[0];
    assert.equal(typedDefinition.columns[0].name, "content");
    assert.equal(
      typedDefinition.columns.some((c) => c.name === "user_id"),
      false,
    );
    const fixtureReport = await tools
      .find((t) => t.name === "test_app_database_access")
      .execute({
        expectedRevision: (await getDatabaseSchema(projectId)).revision,
        actors: ["alice", "bob"],
        fixtures: [
          {
            name: "note",
            table: "notes",
            actor: "alice",
            values: { content: "Synthetic tool-only record" },
          },
        ],
        cases: [
          {
            name: "author reads",
            actor: "alice",
            query: {
              table: "notes",
              action: "select",
              filters: { id: { fixture: "note" } },
            },
            expected: { fixtures: ["note"] },
          },
          {
            name: "other denied",
            actor: "bob",
            query: {
              table: "notes",
              action: "select",
              filters: { id: { fixture: "note" } },
            },
            expected: { denied: true },
          },
        ],
      });
    assert.equal(fixtureReport.passed, true);
    assert.equal(fixtureReport.fixturesRolledBack, true);
    sources.set(
      "src/integrations/bump-database/client.ts",
      `${maintained}\n// changed`,
    );
    await assert.rejects(
      prepareAppBackendBuild(
        String(first.aiProjectId),
        sourceRunner,
        projectId,
      ),
    );
    sources.set("src/integrations/bump-database/client.ts", maintained);
    sources.delete("src/integrations/bump-database/schema.json");
    await assert.rejects(
      prepareAppBackendBuild(
        String(first.aiProjectId),
        sourceRunner,
        projectId,
      ),
    );
    pass(
      "Real agent SQL/user tools enforce creator scope and build contracts reject changed or removed database integration",
    );
    if (process.env.BUMP_TEST_APP_FUNCTIONS === "true") {
      const { deployFunction, setFunctionState, functionDetails } =
        await import("../server/services/app-functions/registry.ts");
      const { invokeFunction } = await import(
        "../server/services/app-functions/invoke.ts"
      );
      const { getDatabaseSchema } = await import(
        "../server/services/app-database/schema.ts"
      );
      await applyDatabaseMigration(
        projectId,
        [
          {
            name: "function_events",
            access: "private",
            columns: [{ name: "content", type: "text", nullable: false }],
          },
        ],
        (await getDatabaseSchema(projectId)).revision,
      );
      const source = `export default async (input, context) => input.write ? context.data({table:'function_events',action:'insert',values:{content:'Function service write',user_id:input.owner}}) : context.data({table:'notes',action:'select'});`;
      const spec = {
        name: "scoped_backend",
        source,
        auth: "member",
        userScopes: [{ table: "notes", actions: ["select"] }],
        serviceScopes: [{ table: "function_events", actions: ["insert"] }],
        expectedRevision: 0,
      };
      const deployed = await deployFunction(projectId, spec, "local|owner");
      const { materializeFunctions } = await import(
        "../server/services/app-functions/source.ts"
      );
      await materializeDatabase(
        String(first.aiProjectId),
        projectId,
        sourceRunner,
      );
      await materializeFunctions(
        String(first.aiProjectId),
        projectId,
        [spec.name],
        sourceRunner,
      );
      await testPresetAccessEvidence(projectId,await getDatabaseSchema(projectId));
      assert.equal(
        (
          await prepareAppBackendBuild(
            String(first.aiProjectId),
            sourceRunner,
            projectId,
          )
        ).functions[0].name,
        spec.name,
      );
      const functionClient = sources.get(
        "src/integrations/bump-functions/client.ts",
      );
      sources.set(
        "src/integrations/bump-functions/client.ts",
        `${functionClient}\n// changed`,
      );
      await assert.rejects(
        prepareAppBackendBuild(
          String(first.aiProjectId),
          sourceRunner,
          projectId,
        ),
      );
      sources.set("src/integrations/bump-functions/client.ts", functionClient);
      const caller = { kind: "user", identity: { id: String(user._id) } };
      assert.equal(
        (await invokeFunction(projectId, spec.name, {}, randomUUID(), caller))
          .value.rows.length,
        1,
      );
      assert.equal(
        (
          await invokeFunction(projectId, spec.name, {}, randomUUID(), {
            kind: "user",
            identity: { id: String(otherUser._id) },
          })
        ).value.rows.length,
        0,
      );
      await assert.rejects(
        invokeFunction(projectId, spec.name, {}, randomUUID(), {
          kind: "user",
        }),
      );
      await assert.rejects(
        invokeFunction(
          projectId,
          spec.name,
          { write: true, owner: String(user._id) },
          randomUUID(),
          caller,
        ),
      );
      const invocationId = randomUUID(),
        writeInput = { write: true, owner: String(user._id) },
        testCaller = { kind: "test", actor: "local|owner" };
      assert.equal(
        (
          await invokeFunction(
            projectId,
            spec.name,
            writeInput,
            invocationId,
            testCaller,
          )
        ).value.rowCount,
        1,
      );
      assert.equal(
        (
          await invokeFunction(
            projectId,
            spec.name,
            writeInput,
            invocationId,
            testCaller,
          )
        ).replayed,
        true,
      );
      await assert.rejects(
        invokeFunction(
          projectId,
          spec.name,
          { ...writeInput, owner: String(otherUser._id) },
          invocationId,
          testCaller,
        ),
      );
      assert.equal(
        (
          await runtimeQuery(
            projectId,
            { table: "function_events", action: "select" },
            { id: String(user._id) },
          )
        ).rows.length,
        1,
      );
      const secondVersion = await deployFunction(
        projectId,
        {
          ...spec,
          source: "export default async()=>({version:2})",
          expectedRevision: 1,
        },
        "local|owner",
      );
      assert.equal(
        (await invokeFunction(projectId, spec.name, {}, randomUUID(), caller))
          .value.version,
        2,
      );
      const rollback = await setFunctionState(projectId, spec.name, {
        version: deployed.version,
        expectedRevision: secondVersion.revision,
      });
      assert.equal(
        (await invokeFunction(projectId, spec.name, {}, randomUUID(), caller))
          .value.rows.length,
        1,
      );
      await setFunctionState(projectId, spec.name, {
        status: "paused",
        expectedRevision: rollback.revision,
      });
      await assert.rejects(
        invokeFunction(projectId, spec.name, {}, randomUUID(), caller),
      );
      await assert.rejects(
        prepareAppBackendBuild(
          String(first.aiProjectId),
          sourceRunner,
          projectId,
        ),
      );
      const details = await functionDetails(projectId, spec.name);
      assert.equal(details.versions.length, 2);
      const atomicSpec = {
        name: "atomic_fixture",
        source:
          "export default async(input,context)=>context.data(input.query)",
        sourcePath: "bump/functions/atomic_fixture.mjs",
        auth: "member",
        userScopes: [{ table: "notes", actions: ["select"] }],
        serviceScopes: [
          { table: "function_events", actions: ["insert", "delete"] },
        ],
        expectedRevision: 0,
      };
      await deployFunction(projectId, atomicSpec, "local|owner");
      const atomicRead = {
        action: "transaction",
        key: randomUUID(),
        steps: [{ table: "notes", action: "select" }],
      };
      assert.equal(
        (
          await invokeFunction(
            projectId,
            "atomic_fixture",
            { query: atomicRead },
            randomUUID(),
            caller,
          )
        ).value.results[0].rows.length,
        1,
      );
      assert.equal(
        (
          await invokeFunction(
            projectId,
            "atomic_fixture",
            { query: { ...atomicRead, key: randomUUID() } },
            randomUUID(),
            { kind: "user", identity: { id: String(otherUser._id) } },
          )
        ).value.results[0].rows.length,
        0,
      );
      await assert.rejects(
        invokeFunction(
          projectId,
          "atomic_fixture",
          {
            query: {
              ...atomicRead,
              key: randomUUID(),
              steps: [
                ...atomicRead.steps,
                {
                  table: "function_events",
                  action: "insert",
                  values: { content: "ungranted" },
                  expectedAffectedRows: 1,
                },
              ],
            },
          },
          randomUUID(),
          caller,
        ),
      );
      const atomicServiceQuery = {
        action: "transaction",
        key: randomUUID(),
        steps: [
          {
            table: "function_events",
            action: "insert",
            values: { content: "Atomic service A", user_id: String(user._id) },
            expectedAffectedRows: 1,
          },
          {
            table: "function_events",
            action: "insert",
            values: { content: "Atomic service B", user_id: String(user._id) },
            expectedAffectedRows: 1,
          },
        ],
      };
      const atomicService = await invokeFunction(
        projectId,
        "atomic_fixture",
        { query: atomicServiceQuery },
        randomUUID(),
        testCaller,
      );
      assert.equal(atomicService.value.results.length, 2);
      for (const item of atomicService.value.results)
        await runtimeQuery(
          projectId,
          {
            table: "function_events",
            action: "delete",
            filters: { id: item.rows[0].id },
          },
          undefined,
          { operationId: randomUUID(), actor: "local-fixture-cleanup" },
        );
      pass(
        "Actual isolated Function transaction broker retains user RLS, checks every step grant before execution and supports explicitly scoped atomic service writes",
      );
      assert.ok(details.invocations.some((item) => item.status === "failed"));
      assert.equal(
        JSON.stringify(details).includes("Function service write"),
        false,
      );
      pass(
        "Immutable function versions, actual isolated member RLS/service scopes, replay fencing, rollback and pause",
      );
      await setFunctionState(projectId, spec.name, {
        status: "active",
        expectedRevision: details.revision,
      });
      const secrets = await import(
        "../server/services/app-database/secrets.ts"
      );
      const grants = await import(
        "../server/services/app-functions/secret-grants.ts"
      );
      const fixtureValue = "local-granted-secret-fixture-value";
      await secrets.saveProjectSecret(projectId, {
        name: "FUNCTION_KEY",
        value: fixtureValue,
        expectedRevision: 0,
      });
      const secretFunction = await deployFunction(
        projectId,
        {
          name: "secret_fixture",
          source: `export default async(input,ctx)=>{ctx.log(ctx.secrets.FUNCTION_KEY);if(input.leak)return ctx.secrets.FUNCTION_KEY;if(input.write)return ctx.data({table:'function_events',action:'insert',values:{content:ctx.secrets.FUNCTION_KEY,user_id:input.owner}});if(input.wait)await new Promise(r=>setTimeout(r,750));return {available:typeof ctx.secrets.FUNCTION_KEY==='string'};}`,
          auth: "member",
          userScopes: [],
          serviceScopes: [{ table: "function_events", actions: ["insert"] }],
          expectedRevision: 0,
        },
        "local|owner",
      );
      assert.equal(
        (
          await invokeFunction(
            projectId,
            "secret_fixture",
            {},
            randomUUID(),
            testCaller,
          )
        ).value.available,
        false,
      );
      const grantInput = {
        name: "secret_fixture",
        version: secretFunction.version,
        secrets: ["FUNCTION_KEY"],
        expectedRevision: 0,
        confirmation: secretFunction.version,
      };
      const forbiddenGrant = await fetch(
        `${base}/projects/${projectId}/database/secret-grants`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-test-role": "admin",
          },
          body: JSON.stringify(grantInput),
        },
      );
      assert.equal(forbiddenGrant.status, 403);
      await assert.rejects(
        grants.setFunctionSecretGrant(
          String(second._id),
          grantInput,
          "local|owner",
        ),
      );
      const granted = await grants.setFunctionSecretGrant(
        projectId,
        grantInput,
        "local|owner",
      );
      assert.equal(JSON.stringify(granted).includes(fixtureValue), false);
      const secretInvocation = randomUUID();
      assert.equal(
        (
          await invokeFunction(
            projectId,
            "secret_fixture",
            {},
            secretInvocation,
            testCaller,
          )
        ).value.available,
        true,
      );
      const secretDetails = await functionDetails(projectId, "secret_fixture");
      assert.equal(
        secretDetails.invocations.find((row) => row.id === secretInvocation)
          .logs.length,
        0,
      );
      await assert.rejects(
        invokeFunction(
          projectId,
          "secret_fixture",
          { leak: true },
          randomUUID(),
          testCaller,
        ),
        (error) => error.code === "APP_FUNCTION_SECRET_OUTPUT_BLOCKED",
      );
      await assert.rejects(
        invokeFunction(
          projectId,
          "secret_fixture",
          { write: true, owner: String(user._id) },
          randomUUID(),
          testCaller,
        ),
      );
      await secrets.saveProjectSecret(projectId, {
        name: "FUNCTION_KEY",
        value: "rotated-local-granted-secret",
        expectedRevision: 1,
      });
      await assert.rejects(
        invokeFunction(
          projectId,
          "secret_fixture",
          {},
          randomUUID(),
          testCaller,
        ),
        (error) => error.code === "APP_FUNCTION_SECRET_CHANGED",
      );
      const renewed = await grants.setFunctionSecretGrant(
        projectId,
        { ...grantInput, expectedRevision: granted.revision },
        "local|owner",
      );
      const newSecretVersion = await deployFunction(
        projectId,
        {
          name: "secret_fixture",
          source:
            "export default async(input,ctx)=>({available:typeof ctx.secrets.FUNCTION_KEY==='string'})",
          auth: "member",
          userScopes: [],
          serviceScopes: [],
          expectedRevision: secretFunction.revision,
        },
        "local|owner",
      );
      assert.equal(
        (
          await invokeFunction(
            projectId,
            "secret_fixture",
            {},
            randomUUID(),
            testCaller,
          )
        ).value.available,
        false,
      );
      await setFunctionState(projectId, "secret_fixture", {
        version: secretFunction.version,
        expectedRevision: newSecretVersion.revision,
      });
      const waitingId = randomUUID();
      const waitingInvocation = invokeFunction(
        projectId,
        "secret_fixture",
        { wait: true },
        waitingId,
        testCaller,
      );
      const waitingOutcome = waitingInvocation.then(
        () => ({ success: true }),
        (error) => ({ success: false, error }),
      );
      const { AppFunctionInvocation: GrantInvocation } = await import(
        "../server/models/AppFunction.mongoose.ts"
      );
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await GrantInvocation.exists({ id: waitingId, status: "running" }))
          break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.ok(
        await GrantInvocation.exists({ id: waitingId, status: "running" }),
      );
      await grants.setFunctionSecretGrant(
        projectId,
        { ...grantInput, secrets: [], expectedRevision: renewed.revision },
        "local|owner",
      );
      assert.equal((await waitingOutcome).success, false);
      await assert.rejects(
        invokeFunction(
          projectId,
          "secret_fixture",
          {},
          secretInvocation,
          testCaller,
        ),
        (error) => error.code === "APP_FUNCTION_SECRET_REVOKED",
      );
      await secrets.deleteProjectSecret(projectId, "FUNCTION_KEY", 2);
      pass(
        "Owner-approved immutable Function secret grants default deny, pin values, suppress logs, block disclosure, reject cross-project/admin access and fence revocation/replay",
      );
      const jobs = await import("../server/services/app-functions/jobs.ts");
      const { AppJob, AppJobOccurrence } = await import(
        "../server/models/AppJob.mongoose.ts"
      );
      const job = await jobs.configureJob(projectId, {
        name: "scheduled_fixture",
        functionName: spec.name,
        schedule: "*/5 * * * *",
        timeZone: "Asia/Karachi",
        input: writeInput,
        enabled: true,
        maxAttempts: 3,
        expectedRevision: 0,
      });
      const runId = randomUUID();
      await jobs.runJobNow(projectId, job.id, runId);
      await jobs.runJobNow(projectId, job.id, runId);
      assert.equal(
        await AppJobOccurrence.countDocuments({ projectId, id: runId }),
        1,
      );
      const { pauseBackend } = await import(
        "../server/services/app-database/service.ts"
      );
      await pauseBackend(projectId, true);
      assert.equal(await jobs.executeOneJob(), true);
      const deferred = await AppJobOccurrence.findOne({
        projectId,
        id: runId,
      }).lean();
      assert.equal(deferred.status, "retry_wait");
      assert.equal(deferred.attempts, 0);
      await pauseBackend(projectId, false);
      await AppJobOccurrence.updateOne(
        { projectId, id: runId },
        { $set: { nextAttemptAt: new Date() } },
      );
      assert.equal(await jobs.executeOneJob(), true);
      assert.equal(
        (await AppJobOccurrence.findOne({ projectId, id: runId })).status,
        "succeeded",
      );
      const beforeReplay = (
        await runtimeQuery(
          projectId,
          { table: "function_events", action: "select" },
          { id: String(user._id) },
        )
      ).rows.length;
      // Simulate interruption after a committed service write but before the occurrence was acknowledged.
      await AppJobOccurrence.updateOne(
        { projectId, id: runId },
        { $set: { status: "retry_wait", nextAttemptAt: new Date() } },
      );
      await jobs.executeOneJob();
      assert.equal(
        (
          await runtimeQuery(
            projectId,
            { table: "function_events", action: "select" },
            { id: String(user._id) },
          )
        ).rows.length,
        beforeReplay,
      );
      const now = new Date();
      await AppJob.updateOne(
        { projectId, id: job.id },
        { $set: { nextRunAt: new Date(now.getTime() - 60_000) } },
      );
      await Promise.all([jobs.dispatchOneJob(now), jobs.dispatchOneJob(now)]);
      assert.equal(
        await AppJobOccurrence.countDocuments({
          projectId,
          jobId: job.id,
          manual: false,
        }),
        1,
      );
      await Promise.all([jobs.executeOneJob(), jobs.executeOneJob()]);
      assert.equal(
        await AppJobOccurrence.countDocuments({
          projectId,
          jobId: job.id,
          manual: false,
          status: "succeeded",
        }),
        1,
      );
      await AppJob.updateOne(
        { projectId, id: job.id },
        { $set: { nextRunAt: new Date(now.getTime() - 20 * 60_000) } },
      );
      await jobs.dispatchOneJob(now);
      assert.equal(
        await AppJobOccurrence.countDocuments({
          projectId,
          jobId: job.id,
          status: "skipped",
        }),
        1,
      );
      const cancelled = randomUUID();
      await jobs.runJobNow(projectId, job.id, cancelled);
      await jobs.toggleJob(projectId, job.id, {
        enabled: false,
        expectedRevision: job.revision,
      });
      await jobs.executeOneJob();
      assert.equal(
        (await AppJobOccurrence.findOne({ projectId, id: cancelled })).status,
        "skipped",
      );
      assert.equal(
        await jobs.dispatchOneJob(new Date(now.getTime() + 86400000)),
        false,
      );
      assert.equal(
        (await jobs.jobDetails(projectId, job.id)).occurrences.length,
        4,
      );
      pass(
        "Durable jobs, duplicate dispatch/worker fencing, interrupted-write retry deduplication, missed-run policy and disabling",
      );
      const { AppFunctionExecution } = await import(
        "../server/models/AppFunctionExecution.mongoose.ts"
      );
      await AppFunctionExecution.init();
      const { AppAuthStorage } = await import(
        "../server/models/AppDatabase.mongoose.ts"
      );
      const executionId = randomUUID(),
        capability = policy.opaqueToken(),
        backendLease = randomUUID();
      await secrets.saveProjectSecret(projectId, {
        name: "CLOUD_KEY",
        value: "cloud-capability-only-fixture",
        expectedRevision: 0,
      });
      const cloudGrantInput = {
        name: spec.name,
        version: deployed.version,
        secrets: ["CLOUD_KEY"],
        expectedRevision: 0,
        confirmation: deployed.version,
      };
      const cloudGrant = await grants.setFunctionSecretGrant(
        projectId,
        cloudGrantInput,
        "local|owner",
      );
      const cloudGrantRef = await grants.functionSecretGrant(
        projectId,
        spec.name,
        deployed.version,
      );
      const backendEpoch = (
        await (
          await import("../server/models/AppDatabase.mongoose.ts")
        ).AppDatabaseBinding.findOne({ projectId }).lean()
      ).authEpoch;
      await AppAuthStorage.updateOne(
        { projectId },
        {
          $push: {
            leases: {
              id: backendLease,
              expiresAt: new Date(Date.now() + 90_000),
            },
          },
        },
      );
      await AppFunctionExecution.create({
        id: executionId,
        projectId,
        name: spec.name,
        version: deployed.version,
        environment: "local",
        status: "running",
        secretHash: policy.tokenHash(capability),
        input: {},
        context: {
          projectId,
          name: spec.name,
          version: deployed.version,
          invocationId: executionId,
          leaseOwner: backendLease,
          authEpoch: backendEpoch,
          caller: { kind: "test", actor: "local|owner" },
          secretGrant: cloudGrantRef,
        },
        deadlineAt: new Date(Date.now() + 60_000),
        expiresAt: new Date(Date.now() + 900_000),
      });
      const runtimeCall = async (
        action,
        body,
        token = capability,
        target = executionId,
      ) => {
        const response = await fetch(`${base}/runtime/${target}/${action}`, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            ...(body === undefined
              ? {}
              : { "Content-Type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, body: await response.json() };
      };
      assert.equal((await runtimeCall("bootstrap")).body.source, source);
      assert.deepEqual((await runtimeCall("bootstrap")).body.input, {});
      assert.equal(
        (await runtimeCall("bootstrap")).body.secrets.CLOUD_KEY,
        "cloud-capability-only-fixture",
      );
      assert.equal(
        (await runtimeCall("log", { message: "cloud-capability-only-fixture" }))
          .status,
        200,
      );
      assert.equal(
        (await AppFunctionExecution.findOne({ id: executionId }).lean()).logs
          .length,
        0,
      );
      assert.equal(
        (await runtimeCall("bootstrap", undefined, policy.opaqueToken()))
          .status,
        403,
      );
      assert.equal(
        (await runtimeCall("bootstrap", undefined, capability, randomUUID()))
          .status,
        403,
      );
      const rpc = {
        operation: "0",
        query: {
          table: "function_events",
          action: "insert",
          values: {
            content: "Broker capability write",
            user_id: String(user._id),
          },
        },
      };
      const beforeBroker = (
        await runtimeQuery(
          projectId,
          { table: "function_events", action: "select" },
          { id: String(user._id) },
        )
      ).rows.length;
      const duplicateRpc = await Promise.all([
        runtimeCall("data", rpc),
        runtimeCall("data", rpc),
      ]);
      assert.ok(duplicateRpc.some((response) => response.status === 200));
      assert.equal(
        (
          await runtimeQuery(
            projectId,
            { table: "function_events", action: "select" },
            { id: String(user._id) },
          )
        ).rows.length,
        beforeBroker + 1,
      );
      assert.equal(
        (
          await runtimeCall("data", {
            ...rpc,
            query: { table: "notes", action: "select" },
          })
        ).status,
        409,
      );
      assert.equal(
        (await runtimeCall("data", { operation: "20", query: rpc.query }))
          .status,
        400,
      );
      assert.equal(
        (
          await runtimeCall("data", {
            operation: "1",
            query: { table: "auth.users", action: "select" },
          })
        ).status,
        400,
      );
      await AppAuthStorage.updateOne(
        { projectId },
        { $pull: { leases: { id: backendLease } } },
      );
      assert.notEqual((await runtimeCall("bootstrap")).status, 200);
      await AppAuthStorage.updateOne(
        { projectId },
        {
          $push: {
            leases: {
              id: backendLease,
              expiresAt: new Date(Date.now() + 90_000),
            },
          },
        },
      );
      assert.equal(
        (await runtimeCall("result", { value: { completed: true } })).status,
        200,
      );
      assert.equal((await runtimeCall("bootstrap")).status, 403);
      const revokedExecution = randomUUID();
      const previousExecution = await AppFunctionExecution.findOne({
        id: executionId,
      })
        .select("+context")
        .lean();
      const cloudFixture = (fixtureId) => ({
        id: fixtureId,
        projectId,
        name: spec.name,
        version: deployed.version,
        environment: "local",
        status: "running",
        secretHash: policy.tokenHash(capability),
        input: {},
        context: {
          ...previousExecution.context,
          invocationId: fixtureId,
        },
        deadlineAt: new Date(Date.now() + 60000),
        expiresAt: new Date(Date.now() + 900000),
      });
      const leakingExecution = randomUUID();
      await AppFunctionExecution.create([
        cloudFixture(revokedExecution),
        cloudFixture(leakingExecution),
      ]);
      assert.equal(
        (
          await runtimeCall(
            "result",
            { value: "cloud-capability-only-fixture" },
            capability,
            leakingExecution,
          )
        ).status,
        403,
      );
      const blockedCloudResult = await AppFunctionExecution.findOne({
        id: leakingExecution,
      })
        .select("+result")
        .lean();
      assert.equal(blockedCloudResult.status, "failed");
      assert.equal(blockedCloudResult.result, null);
      await grants.setFunctionSecretGrant(
        projectId,
        {
          ...cloudGrantInput,
          secrets: [],
          expectedRevision: cloudGrant.revision,
        },
        "local|owner",
      );
      assert.equal(
        (
          await runtimeCall(
            "bootstrap",
            undefined,
            capability,
            revokedExecution,
          )
        ).status,
        403,
      );
      assert.equal(
        (await AppFunctionExecution.findOne({ id: revokedExecution }).lean())
          .status,
        "failed",
      );
      await secrets.deleteProjectSecret(projectId, "CLOUD_KEY", 1);
      await AppAuthStorage.updateOne(
        { projectId },
        { $pull: { leases: { id: backendLease } } },
      );
      pass(
        "Real HTTP cloud capability broker rejects wrong/replayed/expired grants and duplicate or unscoped data calls",
      );
    }
    const { testDatabasePreviewContract } = await import(
      "./test-database-preview-contract.mjs"
    );
    await testDatabasePreviewContract({ project, postgresProjects, pass });
    const exported = await exportProjectData(projectId);
    assert.equal(JSON.stringify(exported).includes("scrypt1:"), false);
    assert.equal(exported.tables.notes.length, 1);
    const archiveSchema = await getDatabaseSchema(projectId);
    await applyDatabaseMigration(
      projectId,
      [
        {
          name: "archive_bulk",
          access: "private",
          columns: [{ name: "content", type: "text", nullable: false }],
        },
      ],
      archiveSchema.revision,
    );
    await withProjectTransaction(projectId, "manager", async (client) => {
      await client.query(
        "INSERT INTO app.archive_bulk(content,user_id) SELECT repeat('x',3000)||n,$1 FROM generate_series(1,12001) n",
        [String(user._id)],
      );
    });
    const { testNativeAdvancedPolicies } = await import(
      "./test-database-native-upgrades.mjs"
    );
    const preservedWorkflow = await testNativeAdvancedPolicies({
      projectId,
      aiProjectId: first.aiProjectId,
      tools,
      sources,
      sourceRunner,
      ownerId: String(user._id),
      dataCall,
      first,
      pass,
    });
    const backup = await createProjectBackup(projectId);
    await applyDatabaseMigration(
      projectId,
      [
        {
          name: "newer_account_refs",
          access: "private",
          columns: [
            { name: "label", type: "text", nullable: false },
            {
              name: "subject_id",
              type: "text",
              nullable: true,
              accountReference: true,
            },
          ],
        },
      ],
      (await getDatabaseSchema(projectId)).revision,
    );
    const newerAccount = await AppUser.create({
      projectId,
      email: "after-backup-native@example.test",
      methods: ["bump"],
      emailVerifiedAt: new Date(),
    });
    const retainedNewTableRow = (
      await runtimeQuery(
        projectId,
        {
          table: "newer_account_refs",
          action: "insert",
          values: {
            label: "Retain saved identity",
            subject_id: String(user._id),
          },
        },
        { id: String(user._id) },
      )
    ).rows[0];
    const clearedNewTableRow = (
      await runtimeQuery(
        projectId,
        {
          table: "newer_account_refs",
          action: "insert",
          values: {
            label: "Account absent from backup",
            subject_id: String(newerAccount._id),
          },
        },
        { id: String(user._id) },
      )
    ).rows[0];
    await runtimeQuery(
      projectId,
      { table: "notes", action: "insert", values: { content: "After backup" } },
      { id: String(user._id) },
    );
    await applyDatabaseMigration(
      projectId,
      [
        {
          name: "required_account_refs",
          access: "private",
          columns: [
            { name: "label", type: "text", nullable: false },
            {
              name: "subject_id",
              type: "text",
              nullable: false,
              accountReference: { onDelete: "restrict" },
            },
          ],
        },
      ],
      (await getDatabaseSchema(projectId)).revision,
    );
    const requiredLink = (
      await runtimeQuery(
        projectId,
        {
          table: "required_account_refs",
          action: "insert",
          values: {
            label: "Required preserved identity",
            subject_id: String(newerAccount._id),
          },
        },
        { id: String(user._id) },
      )
    ).rows[0];
    const newerSession = await accounts.createSession(newerAccount);
    await assert.rejects(
      tools
        .find((t) => t.name === "manage_app_users")
        .execute({ action: "delete", userId: String(newerAccount._id) }),
      (e) => e.code === "APP_AUTH_ACCOUNT_REFERENCED",
    );
    assert.equal(
      (await account("session", {}, newerSession.token)).status,
      200,
    );
    await assert.rejects(
      restoreProjectBackup(projectId, backup.id),
      (e) => e.code === "APP_DATABASE_RECOVERY_INCOMPATIBLE",
    );
    assert.equal(
      (await sharingBackend.requireProjectBackend(projectId)).status,
      "ready",
    );
    assert.equal(
      (await account("session", {}, newerSession.token)).status,
      200,
    );
    assert.equal(
      (
        await runtimeQuery(
          projectId,
          { table: "notes", action: "select" },
          { id: String(user._id) },
        )
      ).rows.length,
      2,
    );
    assert.equal(
      (
        await runtimeQuery(
          projectId,
          {
            table: "required_account_refs",
            action: "select",
            filters: { id: requiredLink.id },
          },
          { id: String(user._id) },
        )
      ).rows[0].subject_id,
      String(newerAccount._id),
    );
    await runtimeQuery(
      projectId,
      {
        table: "required_account_refs",
        action: "delete",
        filters: { id: requiredLink.id },
      },
      { id: String(user._id) },
    );
    pass(
      "Required account relationships block native user deletion and incompatible restore during preflight, preserving live records, ready state and active sessions",
    );
    await restoreProjectBackup(projectId, backup.id);
    const restoredWorkflowTimestamp = (
      await runtimeQuery(
        projectId,
        {
          table: "workflow_records",
          action: "select",
          filters: { id: preservedWorkflow.id },
        },
        { id: String(user._id) },
      )
    ).rows[0].updated_at;
    assert.equal(
      new Date(restoredWorkflowTimestamp).toISOString(),
      new Date(preservedWorkflow.updated_at).toISOString(),
    );
    pass(
      "Managed update timestamp definitions and recorded values survive real staged backup recovery",
    );
    assert.equal(
      (
        await runtimeQuery(
          projectId,
          {
            table: "account_refs",
            action: "select",
            filters: { id: preservedAccountReference.rows[0].id },
          },
          { id: String(user._id) },
        )
      ).rows[0].subject_id,
      String(user._id),
    );
    assert.equal(
      (
        await runtimeQuery(
          projectId,
          {
            table: "workflow_records",
            action: "select",
            filters: { id: preservedWorkflow.id },
          },
          { id: String(user._id) },
        )
      ).rows[0].reviewer_id,
      String(user._id),
    );
    assert.equal(
      (
        await runtimeQuery(
          projectId,
          {
            table: "recovery_orgs",
            action: "select",
            filters: { id: preservedWorkflow.recoveryOrgId },
          },
          { id: String(user._id) },
        )
      ).rows.length,
      1,
    );
    assert.equal(
      (
        await runtimeQuery(
          projectId,
          {
            table: "newer_account_refs",
            action: "select",
            filters: { id: retainedNewTableRow.id },
          },
          { id: String(user._id) },
        )
      ).rows[0].subject_id,
      String(user._id),
    );
    assert.equal(
      (
        await runtimeQuery(
          projectId,
          {
            table: "newer_account_refs",
            action: "select",
            filters: { id: clearedNewTableRow.id },
          },
          { id: String(user._id) },
        )
      ).rows[0].subject_id,
      null,
    );
    assert.equal(
      Number(
        (
          await withProjectTransaction(projectId, "manager", (client) =>
            client.query("SELECT count(*) FROM app.archive_bulk"),
          )
        ).rows[0].count,
      ),
      12001,
    );
    const { AppFunctionInvocation } = await import(
      "../server/models/AppFunction.mongoose.ts"
    );
    const staleInvocation = await AppFunctionInvocation.findOne({
      projectId,
      status: "succeeded",
      kind: "test",
    })
      .select("+result +requestHash +caller")
      .lean();
    if (staleInvocation) {
      const fn = await import("../server/services/app-functions/invoke.ts");
      await assert.rejects(
        fn.invokeFunction(
          projectId,
          staleInvocation.name,
          {},
          staleInvocation.id,
          { kind: "test", actor: "local|owner" },
        ),
        (error) => error.code === "APP_FUNCTION_BACKEND_CHANGED",
      );
    }
    assert.equal(
      (
        await runtimeQuery(
          projectId,
          { table: "notes", action: "select" },
          { id: String(user._id) },
        )
      ).rows.length,
      1,
    );
    assert.equal(await AppSession.countDocuments({ projectId }), 0);
    const restoredLogin = await account("login", {
      email,
      password: `${password}new`,
    });
    assert.equal(restoredLogin.status, 200);
    await manageAppUsers(first, { action: "delete", userId: String(user._id) });
    assert.equal(
      (await account("session", {}, restoredLogin.body.token)).status,
      401,
    );
    assert.equal(
      (await account("login", { email, password: `${password}new` })).status,
      401,
    );
    pass(
      "Consistent backup, secret-free data export, isolated restore, session revocation and user deletion",
    );
    pass(
      "Streamed recovery exceeds the old 10,000-row / 32 MB limits and rejects pre-recovery invocation caches",
    );
    const operations = await import(
      "../server/services/app-database/operations.ts"
    );
    const exportId = randomUUID(),
      exportRequest = { id: exportId, kind: "export" };
    await operations.queueBackendOperation(
      projectId,
      "local|owner",
      exportRequest,
    );
    await operations.queueBackendOperation(
      projectId,
      "local|owner",
      exportRequest,
    );
    await assert.rejects(
      operations.queueBackendOperation(projectId, "local|owner", {
        ...exportRequest,
        kind: "backup",
      }),
    );
    await assert.rejects(
      operations.backendOperation(String(second._id), exportId),
    );
    assert.equal(await operations.executeBackendOperation(), true);
    const exportResult = await operations.backendOperation(projectId, exportId);
    assert.equal(exportResult.status, "succeeded");
    assert.equal(exportResult.downloadReady, true);
    assert.equal(JSON.stringify(exportResult).includes("scrypt1:"), false);
    const { AppBackendOperation } = await import(
      "../server/models/AppBackendOperation.mongoose.ts"
    );
    const privateExport = await AppBackendOperation.findOne({
      projectId,
      id: exportId,
    })
      .select("+object +generation +checksum")
      .lean();
    const archiveServices = await import(
        "../server/services/app-database/archive.ts"
      ),
      exportArchive = await archiveServices.downloadArchive(privateExport);
    let exportedRows = 0;
    try {
      for await (const record of archiveServices.archiveRecords(
        exportArchive.filename,
      )) {
        assert.notEqual(record.type, "account");
        if (record.type === "row" && record.table === "archive_bulk")
          exportedRows++;
      }
    } finally {
      await archiveServices.removeArchive(exportArchive);
    }
    assert.equal(exportedRows, 12001);
    pass(
      "Durable asynchronous large data export, private artifact storage, operation replay and cross-project isolation",
    );
    const csvId = randomUUID();
    await operations.queueBackendOperation(projectId, "local|owner", {
      kind: "csv",
      id: csvId,
      table: "archive_bulk",
      query: {
        columns: ["content"],
        filters: [{ column: "content", operator: "contains", value: "x" }],
        orderBy: "id",
        descending: false,
      },
    });
    await assert.rejects(
      operations.queueBackendOperation(projectId, "local|owner", {
        kind: "csv",
        id: randomUUID(),
        table: "auth.users",
        query: {},
      }),
    );
    assert.equal(await operations.executeBackendOperation(), true);
    const csvResult = await operations.backendOperation(projectId, csvId);
    assert.equal(csvResult.status, "succeeded");
    assert.equal(csvResult.result.rowCount, 12001);
    const csvObject = await AppBackendOperation.findOne({
        projectId,
        id: csvId,
      })
        .select("+object +generation +checksum")
        .lean(),
      csvArchive = await archiveServices.downloadArchive(csvObject);
    try {
      const { createReadStream } = await import("node:fs"),
        { createGunzip } = await import("node:zlib"),
        { createInterface } = await import("node:readline");
      let lines = 0;
      for await (const line of createInterface({
        input: createReadStream(csvArchive.filename).pipe(createGunzip()),
        crlfDelay: Infinity,
      })) {
        if (lines === 0) assert.equal(line.replace(/^\uFEFF/, ""), '"content"');
        lines++;
      }
      assert.equal(lines, 12002);
    } finally {
      await archiveServices.removeArchive(csvArchive);
    }
    pass(
      "Actual asynchronous filtered/selected-column CSV streams more than 10,000 rows without exposing auth tables",
    );
    const { maintainOneProject } = await import(
      "../server/services/app-database/maintenance.ts"
    );
    const retainedExpiredGuest = await AppUser.create({
      projectId,
      isAnonymous: true,
      guestExpiresAt: new Date(Date.now() - 60_000),
      methods: [],
    });
    const removableExpiredGuest = await AppUser.create({
      projectId,
      isAnonymous: true,
      guestExpiresAt: new Date(Date.now() - 60_000),
      methods: [],
    });
    const expiredGuestReference = (
      await runtimeQuery(
        projectId,
        {
          table: "required_account_refs",
          action: "insert",
          values: {
            label: "Retain expired guest identity",
            subject_id: String(retainedExpiredGuest._id),
          },
        },
        { id: String(user._id) },
      )
    ).rows[0];
    await Promise.all([maintainOneProject(), maintainOneProject()]);
    const { AppDatabaseBinding } = await import(
      "../server/models/AppDatabase.mongoose.ts"
    );
    let scheduled = await AppDatabaseBinding.findOne({ projectId }).lean();
    if (!scheduled.lastBackupAt) {
      await maintainOneProject(new Date(Date.now() + 6 * 60_000));
      scheduled = await AppDatabaseBinding.findOne({ projectId }).lean();
    }
    assert.ok(scheduled.lastBackupAt);
    assert.equal(scheduled.maintenanceLeaseUntil, undefined);
    assert.equal(await maintainOneProject(), false);
    assert.ok(
      await AppUser.findOne({ projectId, _id: retainedExpiredGuest._id }),
    );
    assert.equal(
      await AppUser.findOne({ projectId, _id: removableExpiredGuest._id }),
      null,
    );
    assert.equal(typeof scheduled.maintenanceGuestCursor, "string");
    assert.equal(
      (
        await runtimeQuery(
          projectId,
          {
            table: "required_account_refs",
            action: "select",
            filters: { id: expiredGuestReference.id },
          },
          { id: String(user._id) },
        )
      ).rows[0].subject_id,
      String(retainedExpiredGuest._id),
    );
    await runtimeQuery(
      projectId,
      {
        table: "required_account_refs",
        action: "delete",
        filters: { id: expiredGuestReference.id },
      },
      { id: String(user._id) },
    );
    await AppUser.deleteOne({ projectId, _id: retainedExpiredGuest._id });
    pass(
      "Required links retain expired guest identities without blocking scheduled backups or maintenance leases",
    );
    pass(
      "Scheduled project backups claim replica-safe leases and back off until the next maintenance window",
    );
    const { databaseHealth } = await import(
      "../server/services/app-database/health.ts"
    );
    const measured = await databaseHealth(projectId);
    assert.ok(measured.project.sizeBytes > 0);
    assert.ok(measured.sharedHost.maxConnections > 0);
    assert.equal(measured.sharedHost.cpu, null);
    const portabilityId = randomUUID(),
      passphrase = "local private export fixture 2026";
    await assert.rejects(
      operations.queueBackendOperation(projectId, "local|owner", {
        kind: "portability",
        id: portabilityId,
        passphrase,
        confirmed: true,
      }),
    );
    await operations.queueBackendOperation(
      projectId,
      "local|owner",
      { kind: "portability", id: portabilityId, passphrase, confirmed: true },
      true,
    );
    await operations.executeBackendOperation();
    assert.equal(
      (await operations.backendOperation(projectId, portabilityId)).status,
      "succeeded",
    );
    const portable = await AppBackendOperation.findOne({
      projectId,
      id: portabilityId,
    })
      .select("+object +generation +input")
      .lean();
    assert.equal(JSON.stringify(portable.input).includes(passphrase), false);
    assert.equal(portable.input?.portability, undefined);
    assert.equal(portable.historyExpiresAt, undefined);
    const { mkdtemp, writeFile, rm } = await import("node:fs/promises"),
      { tmpdir } = await import("node:os"),
      path = await import("node:path");
    const portableDirectory = await mkdtemp(
      path.join(tmpdir(), "bump-native-portability-"),
    );
    try {
      const bytes = (
        await (
          await import("../server/local/storage.ts")
        )
          .createStorage()
          .bucket(
            (
              await import("../server/utils/runtimeStorageConfig.ts")
            ).getProjectsBucketName(),
          )
          .file(portable.object, { generation: portable.generation })
          .download()
      )[0];
      assert.equal(bytes.includes(Buffer.from("scrypt1:")), false);
      await writeFile(path.join(portableDirectory, "private.bumpdb"), bytes, {
        mode: 0o600,
      });
      await (
        await import("./decrypt-database-portability.mjs")
      ).decryptDatabasePortability(
        path.join(portableDirectory, "private.bumpdb"),
        path.join(portableDirectory, "private.gz"),
        passphrase,
      );
      let foundAccount = false;
      for await (const record of archiveServices.archiveRecords(
        path.join(portableDirectory, "private.gz"),
      ))
        if (
          record.type === "account" &&
          record.table === "users" &&
          record.row.data.passwordHash
        )
          foundAccount = true;
      assert.equal(foundAccount, true);
    } finally {
      await rm(portableDirectory, { recursive: true, force: true });
    }
    pass(
      "Measured PostgreSQL health and owner-only encrypted private account portability with offline decryption",
    );
    const orphanId = randomUUID(),
      orphanObject = `database-exports/${projectId}/${orphanId}.csv.gz`,
      storage = (await import("../server/local/storage.ts")).createStorage(),
      bucket = storage.bucket(
        (
          await import("../server/utils/runtimeStorageConfig.ts")
        ).getProjectsBucketName(),
      );
    await bucket.file(orphanObject).save(Buffer.from("orphaned upload"));
    await AppBackendOperation.create({
      id: orphanId,
      projectId,
      environment: (
        await import("../server/services/app-database/config.ts")
      ).databaseConfig().environment,
      kind: "csv",
      actor: "local|owner",
      requestHash: "fixture-orphan",
      status: "failed",
      phase: "fixture interrupted after upload",
    });
    assert.equal((await bucket.file(orphanObject).exists())[0], true);
    await operations.executeBackendOperation();
    assert.equal((await bucket.file(orphanObject).exists())[0], false);
    const cleaned = await AppBackendOperation.findOne({ id: orphanId }).lean();
    assert.ok(cleaned.artifactsCleanedAt);
    assert.ok(cleaned.historyExpiresAt);
    pass(
      "Terminal export cleanup reclaims an orphaned private upload before operation history expires",
    );
    const recovery = await import("../server/services/app-database/backups.ts"),
      { AppAuthStorage } = await import(
        "../server/models/AppDatabase.mongoose.ts"
      );
    const recoveryMarker = (
      await withProjectTransaction(projectId, "owner", (client) =>
        client.query(
          "SELECT id FROM bump_internal.operations WHERE actor='backend-recovery' ORDER BY created_at DESC LIMIT 1",
        ),
      )
    ).rows[0].id;
    await AppAuthStorage.updateOne(
      { projectId },
      {
        $set: {
          migrating: true,
          recoveryId: recoveryMarker.slice("recovery:".length),
          recoveryUntil: new Date(Date.now() - 1000),
          recoveryPreviousPaused: false,
          recoveryBackupId: backup.id,
        },
      },
    );
    const serviceForRecovery = await import(
      "../server/services/app-database/service.ts"
    );
    await serviceForRecovery.pauseBackend(projectId, true, true);
    assert.equal((await recovery.recoveryStatus(projectId)).canReconcile, true);
    const reconciled = await recovery.reconcileProjectRecovery(projectId);
    assert.equal(reconciled.replacementCommitted, true);
    assert.equal(
      (await serviceForRecovery.databaseState(projectId, true)).status,
      "ready",
    );
    assert.equal((await recovery.recoveryStatus(projectId)).inProgress, false);
    pass(
      "Expired interrupted recovery reconciles a committed SQL marker without replaying replacement or leaving the backend fenced",
    );
    const removedProject = await project("native-removal-fixture"),
      removedId = String(removedProject._id);
    postgresProjects.push(removedId);
    const { ensureProjectBackend, databaseState, pauseBackend } = await import(
      "../server/services/app-database/service.ts"
    );
    await ensureProjectBackend(removedId);
    await applyDatabaseMigration(
      removedId,
      [
        {
          name: "kept",
          access: "private",
          columns: [{ name: "value", type: "text", nullable: false }],
        },
      ],
      0,
    );
    await withProjectTransaction(removedId, "manager", (client) =>
      client.query("INSERT INTO app.kept(value,user_id) VALUES($1,$2)", [
        "quarantine fixture",
        String(user._id),
      ]),
    );
    const lifecycle = await import(
      "../server/services/app-database/lifecycle.ts"
    );
    let removal = await lifecycle.reviewDatabaseRemoval(
      removedId,
      "local|owner",
      removedProject.name,
    );
    await assert.rejects(
      lifecycle.removeProjectDatabase(
        removedId,
        "local|owner",
        removedProject.name,
        { reviewToken: removal.token, confirmation: "wrong name" },
      ),
    );
    await assert.rejects(
      lifecycle.removeProjectDatabase(
        removedId,
        "local|other",
        removedProject.name,
        { reviewToken: removal.token, confirmation: removedProject.name },
      ),
    );
    await lifecycle.removeProjectDatabase(
      removedId,
      "local|owner",
      removedProject.name,
      { reviewToken: removal.token, confirmation: removedProject.name },
    );
    assert.equal((await databaseState(removedId, true)).status, "removed");
    await assert.rejects(ensureProjectBackend(removedId));
    await assert.rejects(
      async () => await AppUser.find({ projectId: removedId }),
    );
    await lifecycle.undoDatabaseRemoval(removedId);
    assert.equal((await databaseState(removedId, true)).status, "paused");
    await pauseBackend(removedId, false);
    assert.equal(
      Number(
        (
          await withProjectTransaction(removedId, "manager", (client) =>
            client.query("SELECT count(*) FROM app.kept"),
          )
        ).rows[0].count,
      ),
      1,
    );
    removal = await lifecycle.reviewDatabaseRemoval(
      removedId,
      "local|owner",
      removedProject.name,
    );
    await lifecycle.removeProjectDatabase(
      removedId,
      "local|owner",
      removedProject.name,
      { reviewToken: removal.token, confirmation: removedProject.name },
    );
    await AppDatabaseBinding.updateOne(
      { projectId: removedId },
      { $set: { recoverUntil: new Date(Date.now() - 1000) } },
    );
    assert.equal(await lifecycle.purgeOneRemovedDatabase(), true);
    assert.ok((await databaseState(removedId, true)).purgedAt);
    await assert.rejects(ensureProjectBackend(removedId));
    await assert.rejects(lifecycle.undoDatabaseRemoval(removedId));
    await assert.rejects(
      async () => await AppUser.find({ projectId: removedId }),
    );
    assert.equal((await databaseState(projectId, true)).status, "ready");
    assert.equal(
      (await databaseState(String(second._id), true)).status,
      "ready",
    );
    pass(
      "Reviewed typed removal, private quarantine/undo, exact logical-database purge and permanent no-Mongo-fallback authority",
    );
    const quotaRequests = await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        operations.queueBackendOperation(String(second._id), "local|owner", {
          kind: "backup",
          id: randomUUID(),
        }),
      ),
    );
    assert.equal(
      quotaRequests.filter((result) => result.status === "fulfilled").length,
      10,
    );
    assert.equal(
      await AppBackendOperation.countDocuments({
        projectId: String(second._id),
        status: "queued",
      }),
      10,
    );
    pass(
      "Concurrent background admission enforces the ten-operation per-project quota across races",
    );
  }
  console.log(
    `${checks.length} native app-auth integration groups passed. No Supabase or external email was used.`,
  );
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  await (
    await import("../server/services/app-database/metrics.ts")
  ).flushBackendMetrics();
  if (postgresMode) {
    const { createStorage } = await import("../server/local/storage.ts");
    const { getProjectsBucketName } = await import(
      "../server/utils/runtimeStorageConfig.ts"
    );
    for (const projectId of postgresProjects) {
      await createStorage()
        .bucket(getProjectsBucketName())
        .deleteFiles({ prefix: `database-backups/${projectId}/` });
      await createStorage()
        .bucket(getProjectsBucketName())
        .deleteFiles({ prefix: `app-functions/${projectId}/` });
      await createStorage()
        .bucket(getProjectsBucketName())
        .deleteFiles({ prefix: `database-exports/${projectId}/` });
      await createStorage()
        .bucket(getProjectsBucketName())
        .deleteFiles({ prefix: `database-portability/${projectId}/` });
    }
    const { closeDatabasePools } = await import(
      "../server/services/app-database/postgres.ts"
    );
    const { projectNames, quoteIdentifier } = await import(
      "../server/services/app-database/config.ts"
    );
    const { Client } = await import("pg");
    await closeDatabasePools();
    const control = new Client({
      connectionString: process.env.BUMP_DATABASE_ADMIN_URL,
    });
    await control.connect();
    try {
      for (const projectId of postgresProjects) {
        const names = projectNames(projectId);
        assert.match(names.database, /^bump_test_[a-f0-9]{6}_[a-f0-9]{24}$/);
        await control.query(
          `DROP DATABASE IF EXISTS ${quoteIdentifier(names.database)} WITH (FORCE)`,
        );
        for (const role of [
          names.runtime,
          names.manager,
          names.auth,
          names.owner,
        ])
          await control.query(`DROP ROLE IF EXISTS ${quoteIdentifier(role)}`);
      }
    } finally {
      await control.end();
    }
  }
  if (mongoose.connection.readyState === 1) {
    assert.equal(mongoose.connection.name, database);
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
}
// The real publisher imports long-lived application timers/pubsub clients.
// Exit only after every assertion and the awaited fixture cleanup succeeded.
// An exception above bypasses this success path and retains its failing exit.
if (postgresMode) process.stdout.write("", () => process.exit(0));
