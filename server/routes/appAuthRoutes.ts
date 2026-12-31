import express from "express";
import rateLimit from "express-rate-limit";
import { auth0 } from "../../src/lib/auth0.js";
import ProjectMetadata from "../models/ProjectMetadata.mongoose.js";
import { Profile } from "../models/Profile.mongoose.js";
import {
  AppAuthRequest,
  AppAuthSettings,
  AppUser,
  AppSession,
  createNativeGuest,
} from "../services/app-auth/store.js";
import {
  appCallback,
  escapeHtml,
  opaqueToken,
  tokenHash,
  validOpaque,
  verifiedIdentity,
  platformOrigin,
  googleCallbackUri,
  previewOrigin,
  pkceChallenge,
} from "../services/app-auth/policy.js";
import {
  emailAddress,
  hashPassword,
  passwordValue,
  checkPassword,
  createSession,
  sessionUser,
  publicUser,
  socialUser,
  appUserCanSignIn,
} from "../services/app-auth/accounts.js";
import { emailReady, sendAccountEmail } from "../services/app-auth/email.js";
import { accountPolicy } from "../services/app-auth/settings.js";
import { changePassword } from "../services/app-auth/credentials.js";
import { beginProviderLink, finishProviderLink } from "../services/app-auth/provider-link.js";
import { consumeEmailGrant } from "../services/app-auth/grants.js";
import {
  requestEmailChange,
  confirmEmailChange,
} from "../services/app-auth/email-change.js";
import {
  requestCurrentEmailVerification,
  confirmCurrentEmailVerification,
} from "../services/app-auth/email-verification.js";
import { checkProjectAccess, projectRoleAccess } from "../utils/workspaceUtils.js";
import { providerAvailability } from "../services/app-auth/management.js";
import {
  socialCallback,
  providerClientId,
  providerClientSecret,
  verifyProviderIdentity,
  type ExtraProvider,
} from "../services/app-auth/social.js";

const router = express.Router();
function finishAuthorization(res: express.Response, destination: URL, popup: boolean, status: 302 | 303) {
  if (!popup) return res.redirect(status, destination.toString());
  const nonce = opaqueToken();
  const payload = {
    type: "bump:app-auth-result",
    method: destination.searchParams.get("bump_auth"),
    state: destination.searchParams.get("state"),
    code: destination.searchParams.get("code"),
    error: destination.searchParams.get("error"),
  };
  // The origin was revalidated by context(). Only the initiating frame holds the verifier.
  const args = [payload, destination.origin].map(value => JSON.stringify(value).replace(/</g, "\\u003c")).join(",");
  res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`);
  return res.type("html").send(`<!doctype html><html lang="en"><meta charset="utf-8"><title>App sign-in</title><p>Return to your app preview to continue.</p><script nonce="${nonce}">if(window.opener)window.opener.postMessage(${args});</script></html>`);
}
function exchangeMethod(
  callback: unknown,
): "google" | "bump" | "apple" | "microsoft" {
  const method = new URL(String(callback)).searchParams.get("bump_auth");
  if (!["google", "bump", "apple", "microsoft"].includes(method || ""))
    throw new Error("Invalid sign-in method.");
  return method as "google" | "bump" | "apple" | "microsoft";
}
router.use(
  express.json({ limit: "8kb" }),
  express.urlencoded({ extended: false, limit: "8kb" }),
);
router.use(
  rateLimit({
    windowMs: 60_000,
    limit: 120,
    message: { error: "Too many account requests. Please wait and try again." },
  }),
);
router.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  next();
});
const run =
  (
    handler: (req: express.Request, res: express.Response) => Promise<unknown>,
  ) =>
  async (req: express.Request, res: express.Response) => {
    try {
      await handler(req, res);
    } catch (error: any) {
      res.status(error.statusCode || 400).json({
        error:
          error.code === 11000
            ? "An account already uses this email. Try signing in."
            : error instanceof Error && !error.name.includes("Mongo")
              ? error.message
              : "Sign-in could not be completed. Please try again.",
      });
    }
  };

async function context(
  projectId: unknown,
  callback: unknown,
  method: "email" | "google" | "bump" | "apple" | "microsoft" = "bump",
) {
  if (typeof projectId !== "string" || !/^[a-f0-9]{24}$/.test(projectId))
    throw new Error("Invalid app");
  const project = await ProjectMetadata.findOne({
    _id: projectId,
    status: { $ne: "deleted" },
  });
  if (!project) throw new Error("App not found");
  const destination = await appCallback(
    callback,
    project,
    method === "email" ? ["verify", "reset", "invite"] : [method],
  );
  const settings = await AppAuthSettings.findOne({ projectId: project._id });
  if (!settings?.methods.includes(method))
    throw new Error("This sign-in method is not enabled.");
  return { project, settings, destination };
}

router.get(
  "/authorize",
  run(async (req, res) => {
    const {
      projectId,
      redirect_uri,
      state,
      code_challenge,
      code_challenge_method,
    } = req.query;
    if (
      !validOpaque(state) ||
      !validOpaque(code_challenge) ||
      code_challenge_method !== "S256"
    )
      throw new Error("Invalid PKCE");
    const { project, destination } = await context(projectId, redirect_uri);
    const session = await auth0.getSession(req);
    if (!session?.user?.sub)
      return res.redirect(
        `/auth/login?returnTo=${encodeURIComponent(`/api/app-auth/authorize?${new URLSearchParams({ projectId: String(projectId), redirect_uri: String(redirect_uri), state, code_challenge, code_challenge_method: "S256", ...(req.query.response_mode === "popup" ? { response_mode: "popup" } : {}) })}`)}`,
      );
    const identity = verifiedIdentity(session.user);
    if (
      (await Profile.findOne({ auth0Id: identity.subject }).select("deletedAt"))
        ?.deletedAt
    )
      throw new Error("Inactive account");
    // Private previews and restricted publications retain their existing access boundary.
    const publicOrigins = [
      project.publishedUrl ? new URL(project.publishedUrl).origin : "",
      project.customDomainStatus === "active"
        ? `https://${project.customDomain}`
        : "",
    ];
    if (
      !publicOrigins.includes(destination.origin) ||
      (project.publishVisibility && project.publishVisibility !== "public")
    ) {
      const access = publicOrigins.includes(destination.origin) ? projectRoleAccess : checkProjectAccess;
      if (!(await access(project, identity.subject)).hasAccess)
        throw new Error("App access required");
    }
    const request = opaqueToken();
    await AppAuthRequest.create({
      tokenHash: tokenHash(request),
      phase: "consent",
      popup: req.query.response_mode === "popup",
      projectId: project._id,
      ...identity,
      callback: destination.toString(),
      state,
      challenge: code_challenge,
      expiresAt: new Date(Date.now() + 600_000),
    });
    // The consent form's redirect lands on this validated app origin. Permit
    // that redirect in form-action while keeping all other destinations blocked.
    res.setHeader(
      "Content-Security-Policy",
      `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${destination.origin}; frame-ancestors 'none'; base-uri 'none'`,
    );
    res
      .type("html")
      .send(
        `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Continue with Bump AI</title><style>body{font:16px system-ui;background:#111218;color:#f5f5f5;margin:0;min-height:100vh;display:grid;place-items:center}main{max-width:420px;padding:32px}p{line-height:1.6;color:#b9bdc9}button{padding:12px 18px;border-radius:8px;border:0;cursor:pointer;margin-right:8px}button[value=allow]{background:#6677ee;color:white}small{overflow-wrap:anywhere}</style><main><h1>Continue to ${escapeHtml(project.name)}</h1><p>Share your name and verified email address with this app. Continue to sign in, create an app account, or finish linking Bump AI from your account settings.</p><p>Signed in as <strong>${escapeHtml(identity.email)}</strong></p><p><small>${escapeHtml(destination.origin)}</small></p><form method="post" action="/api/app-auth/consent"><input type="hidden" name="request" value="${request}"><button name="decision" value="allow">Allow and continue</button><button name="decision" value="deny">Cancel</button></form></main></html>`,
      );
  }),
);

router.post(
  "/consent",
  run(async (req, res) => {
    // A sandboxed app preview can give a same-origin form POST an opaque
    // ("null") Origin. The one-use request below is also bound to this Bump
    // session, so allow that browser navigation while rejecting cross-site POSTs.
    const opaqueSameOriginForm =
      req.headers.origin === "null" &&
      req.headers["sec-fetch-site"] === "same-origin" &&
      req.headers["sec-fetch-mode"] === "navigate" &&
      req.headers["sec-fetch-dest"] === "document" &&
      req.is("application/x-www-form-urlencoded") ===
        "application/x-www-form-urlencoded";
    const validOrigin =
      req.headers.origin === platformOrigin() || opaqueSameOriginForm;
    const validRequest = validOpaque(req.body?.request);
    const validDecision = ["allow", "deny"].includes(req.body?.decision);
    if (!validOrigin || !validRequest || !validDecision)
      throw new Error("Invalid consent");
    const session = await auth0.getSession(req);
    if (!session?.user) throw new Error("Sign in again");
    const identity = verifiedIdentity(session.user);
    const pending = await AppAuthRequest.findOneAndDelete({
      tokenHash: tokenHash(req.body.request),
      phase: "consent",
      subject: identity.subject,
      email: identity.email,
      expiresAt: { $gt: new Date() },
    }).lean();
    if (!pending) throw new Error("Consent expired");
    const { destination } = await context(
      String(pending.projectId),
      pending.callback,
    );
    destination.searchParams.set("state", pending.state);
    if (req.body.decision === "deny")
      destination.searchParams.set("error", "access_denied");
    else {
      const code = opaqueToken();
      await AppAuthRequest.create({
        ...pending,
        _id: undefined,
        tokenHash: tokenHash(code),
        phase: "code",
        expiresAt: new Date(Date.now() + 60_000),
      });
      destination.searchParams.set("code", code);
    }
    finishAuthorization(res, destination, pending.popup, 303);
  }),
);

// Public code exchange: exact app origin + PKCE replace a shared browser secret.
router.options(
  "/token",
  run(async (req, res) => {
    const method = exchangeMethod(req.query.redirect_uri);
    const { destination } = await context(
      req.query.projectId,
      req.query.redirect_uri,
      method,
    );
    if (req.headers.origin !== destination.origin)
      throw new Error("Invalid origin");
    res.setHeader("Access-Control-Allow-Origin", destination.origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "POST");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.sendStatus(204);
  }),
);
router.post(
  "/token",
  run(async (req, res) => {
    const method = exchangeMethod(req.query.redirect_uri);
    const { project, settings, destination } = await context(
      req.query.projectId,
      req.query.redirect_uri,
      method,
    );
    if (
      req.headers.origin !== destination.origin ||
      !validOpaque(req.body?.code) ||
      !validOpaque(req.body?.code_verifier)
    )
      throw new Error("Invalid exchange");
    res.setHeader("Access-Control-Allow-Origin", destination.origin);
    res.setHeader("Vary", "Origin");
    const grant = await AppAuthRequest.findOneAndDelete({
      tokenHash: tokenHash(req.body.code),
      phase: method === "bump" ? "code" : `${method}-code`,
      projectId: project._id,
      callback: destination.toString(),
      challenge: pkceChallenge(req.body.code_verifier),
      expiresAt: { $gt: new Date() },
    });
    if (!grant) throw new Error("Sign-in expired. Start again.");
    if (
      method === "bump" &&
      (await Profile.findOne({ auth0Id: grant.subject }).select("deletedAt"))
        ?.deletedAt
    )
      throw new Error("Account unavailable.");
    if (Object.hasOwn(req.body, "linkTicket")) {
      if ((method !== "bump" && method !== "google") || !providerAvailability()[method])
        throw new Error("This sign-in method cannot be linked.");
      const user = await finishProviderLink({
        projectId: String(project._id), method, callback: destination.toString(),
        challenge: grant.challenge, bearer: req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1],
        recentLoginMinutes: accountPolicy(settings).recentLoginMinutes,
      }, req.body.linkTicket, grant);
      return res.json(await createSession(user));
    }
    const user = await socialUser(
      String(project._id),
      method,
      {
        subject: grant.subject,
        email: grant.email,
        name: grant.name || "",
        emailVerified: grant.emailVerified,
      },
      settings.signupEnabled,
    );
    res.json(await createSession(user));
  }),
);

export const googleReady = () =>
  Boolean(
    process.env.APP_AUTH_GOOGLE_CLIENT_ID &&
    process.env.APP_AUTH_GOOGLE_CLIENT_SECRET,
  );
router.get(
  "/google",
  run(async (req, res) => {
    if (!googleReady())
      throw new Error("Google sign-in needs platform configuration.");
    const { project, destination } = await context(
      req.query.projectId,
      req.query.redirect_uri,
      "google",
    );
    if (
      !validOpaque(req.query.state) ||
      !validOpaque(req.query.code_challenge) ||
      req.query.code_challenge_method !== "S256"
    )
      throw new Error("Invalid sign-in request.");
    const state = opaqueToken(),
      verifier = opaqueToken();
    await AppAuthRequest.create({
      tokenHash: tokenHash(state),
      phase: "google",
      popup: req.query.response_mode === "popup",
      projectId: project._id,
      callback: destination.toString(),
      state: req.query.state,
      challenge: req.query.code_challenge,
      verifier,
      expiresAt: new Date(Date.now() + 600_000),
    });
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      client_id: process.env.APP_AUTH_GOOGLE_CLIENT_ID!,
      redirect_uri: googleCallbackUri(),
      response_type: "code",
      scope: "openid email profile",
      state,
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: "S256",
    }).toString();
    res.redirect(url.toString());
  }),
);
router.get(
  "/google/callback",
  run(async (req, res) => {
    if (!validOpaque(req.query.state))
      throw new Error("Invalid Google callback.");
    const pending = await AppAuthRequest.findOneAndDelete({
      tokenHash: tokenHash(req.query.state),
      phase: "google",
      expiresAt: { $gt: new Date() },
    }).select("+verifier");
    if (!pending) throw new Error("Google sign-in expired.");
    const { destination } = await context(
      String(pending.projectId),
      pending.callback,
      "google",
    );
    destination.searchParams.set("state", pending.state);
    if (req.query.error) {
      destination.searchParams.set("error", "access_denied");
      return finishAuthorization(res, destination, pending.popup, 302);
    }
    if (typeof req.query.code !== "string" || req.query.code.length > 4096)
      throw new Error("Invalid Google callback.");
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: req.query.code,
        client_id: process.env.APP_AUTH_GOOGLE_CLIENT_ID!,
        client_secret: process.env.APP_AUTH_GOOGLE_CLIENT_SECRET!,
        redirect_uri: googleCallbackUri(),
        grant_type: "authorization_code",
        code_verifier: pending.verifier,
      }),
    });
    if (!tokenResponse.ok)
      throw new Error("Google could not complete sign-in.");
    const tokens = await tokenResponse.json();
    if (typeof tokens.access_token !== "string")
      throw new Error("Invalid Google response.");
    const profile = await fetch(
      "https://openidconnect.googleapis.com/v1/userinfo",
      {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!profile.ok) throw new Error("Google identity could not be verified.");
    const identity = await profile.json();
    if (typeof identity.sub !== "string" || identity.email_verified !== true)
      throw new Error("Google must provide a verified email.");
    const code = opaqueToken();
    await AppAuthRequest.create({
      tokenHash: tokenHash(code),
      phase: "google-code",
      projectId: pending.projectId,
      callback: pending.callback,
      challenge: pending.challenge,
      state: pending.state,
      subject: identity.sub,
      email: emailAddress(identity.email),
      name:
        typeof identity.name === "string" ? identity.name.slice(0, 200) : "",
      expiresAt: new Date(Date.now() + 60_000),
    });
    destination.searchParams.set("code", code);
    finishAuthorization(res, destination, pending.popup, 302);
  }),
);

for (const provider of ["apple", "microsoft"] as ExtraProvider[]) {
  router.get(
    `/${provider}`,
    run(async (req, res) => {
      if (!providerAvailability()[provider])
        throw new Error(`${provider} sign-in needs platform configuration.`);
      const { project, destination } = await context(
        req.query.projectId,
        req.query.redirect_uri,
        provider,
      );
      if (
        !validOpaque(req.query.state) ||
        !validOpaque(req.query.code_challenge) ||
        req.query.code_challenge_method !== "S256"
      )
        throw new Error("Invalid sign-in request.");
      const state = opaqueToken(),
        verifier = opaqueToken(),
        nonce = opaqueToken();
      await AppAuthRequest.create({
        tokenHash: tokenHash(state),
        phase: provider,
        popup: req.query.response_mode === "popup",
        projectId: project._id,
        callback: destination.toString(),
        state: req.query.state,
        challenge: req.query.code_challenge,
        verifier,
        nonce,
        expiresAt: new Date(Date.now() + 600000),
      });
      const url = new URL(
        provider === "apple"
          ? "https://appleid.apple.com/auth/authorize"
          : "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
      );
      url.search = new URLSearchParams({
        client_id: providerClientId(provider),
        redirect_uri: socialCallback(provider),
        response_type: "code",
        scope: provider === "apple" ? "name email" : "openid email profile",
        state,
        nonce,
        ...(provider === "apple"
          ? { response_mode: "form_post" }
          : {
              code_challenge: pkceChallenge(verifier),
              code_challenge_method: "S256",
            }),
      }).toString();
      res.redirect(url.toString());
    }),
  );
  const callback = run(async (req, res) => {
    const fields = provider === "apple" ? req.body : req.query;
    if (!validOpaque(fields?.state))
      throw new Error("Invalid provider callback.");
    const pending = await AppAuthRequest.findOneAndDelete({
      tokenHash: tokenHash(fields.state),
      phase: provider,
      expiresAt: { $gt: new Date() },
    }).select("+verifier +nonce");
    if (!pending) throw new Error("Sign-in expired.");
    const { destination } = await context(
      String(pending.projectId),
      pending.callback,
      provider,
    );
    destination.searchParams.set("state", pending.state);
    if (fields.error) {
      destination.searchParams.set("error", "access_denied");
      return finishAuthorization(res, destination, pending.popup, 303);
    }
    if (typeof fields.code !== "string" || fields.code.length > 4096)
      throw new Error("Invalid provider authorization code.");
    const response = await fetch(
      provider === "apple"
        ? "https://appleid.apple.com/auth/token"
        : "https://login.microsoftonline.com/common/oauth2/v2.0/token",
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: providerClientId(provider),
          client_secret: providerClientSecret(provider),
          redirect_uri: socialCallback(provider),
          code: fields.code,
          ...(provider === "microsoft"
            ? { code_verifier: pending.verifier }
            : {}),
        }),
      },
    );
    if (!response.ok)
      throw new Error("The provider could not complete sign-in.");
    const tokens = await response.json();
    const identity = await verifyProviderIdentity(
      provider,
      tokens.id_token,
      pending.nonce,
    );
    const code = opaqueToken();
    await AppAuthRequest.create({
      tokenHash: tokenHash(code),
      phase: `${provider}-code`,
      projectId: pending.projectId,
      callback: pending.callback,
      challenge: pending.challenge,
      ...identity,
      expiresAt: new Date(Date.now() + 60000),
    });
    destination.searchParams.set("code", code);
    finishAuthorization(res, destination, pending.popup, 303);
  });
  if (provider === "apple") router.post(`/${provider}/callback`, callback);
  else router.get(`/${provider}/callback`, callback);
}

const accountAttempts = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10,
  message: {
    error:
      "Too many attempts for this account or email flow. Please wait and try again.",
  },
  skip: (req) =>
    req.method !== "POST" ||
    ![
      "signup",
      "forgot",
      "login",
      "reset",
      "invite",
      "verify",
      "change_password",
      "change_email",
      "email_change_old",
      "email_change_new",
    ].includes(req.body?.action),
  keyGenerator: (req) =>
    tokenHash(
      `${req.params.projectId}:${typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : String(req.body?.token || "")}`,
    ),
});
const anonymousAttempts = rateLimit({
  windowMs: 60_000,
  limit: 10,
  message: { error: "Too many new guest requests. Please wait and try again." },
  skip: (req) => req.method !== "POST" || req.body?.action !== "anonymous",
});
router.use(
  "/:projectId/account",
  anonymousAttempts,
  accountAttempts,
  run(async (req, res) => {
    const { projectId } = req.params;
    if (typeof projectId !== "string" || !/^[a-f0-9]{24}$/.test(projectId))
      throw new Error("Invalid app.");
    const project = await ProjectMetadata.findOne({
      _id: projectId,
      status: { $ne: "deleted" },
    });
    if (!project) throw new Error("App not found.");
    // Provider availability is public metadata needed before any sign-in. This also
    // lets the build verifier render the actual signed-out UI on its isolated origin.
    if (req.method === "POST" && req.body?.action === "config") {
      const settings = await AppAuthSettings.findOne({ projectId });
      res.setHeader("Access-Control-Allow-Origin", "*");
      return res.json({
        methods: (settings?.methods || []).filter(
          (method: keyof ReturnType<typeof providerAvailability>) =>
            providerAvailability()[method],
        ),
        signupEnabled: settings?.signupEnabled ?? false,
        allowAnonymous: Boolean(settings?.allowAnonymous),
        passwordPolicy: accountPolicy(settings),
      });
    }
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "POST");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization",
      );
      return res.sendStatus(204);
    }
    if (typeof req.headers.origin !== "string")
      throw new Error("Invalid origin.");
    await appCallback(`${req.headers.origin}/?bump_auth=verify`, project);
    res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
    res.setHeader("Vary", "Origin");
    if (req.method !== "POST") return res.sendStatus(405);
    const settings = await AppAuthSettings.findOne({ projectId });
    const action = req.body?.action;
    const bearer =
      req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
    if (action === "session") {
      try {
        return res.json({
          user: publicUser(await sessionUser(projectId, bearer)),
        });
      } catch {
        return res.status(401).json({ error: "Sign in again." });
      }
    }
    if (action === "logout") {
      if (bearer)
        await AppSession.deleteOne({ projectId, tokenHash: tokenHash(bearer) });
      return res.json({ success: true });
    }
    if (!settings || (!settings.methods.length && !settings.allowAnonymous))
      throw new Error("App accounts are not enabled.");
    if (action === "begin_provider_link") {
      const method: unknown = req.body.method;
      if ((method !== "google" && method !== "bump") || !settings.methods.includes(method) || !providerAvailability()[method])
        throw new Error("This sign-in method cannot be linked.");
      const destination = await appCallback(req.body.callback, project, [method]);
      if (destination.origin !== req.headers.origin) throw new Error("Invalid link origin.");
      return res.json(await beginProviderLink({
        projectId, method, callback: destination.toString(), challenge: req.body.challenge, bearer,
        recentLoginMinutes: accountPolicy(settings).recentLoginMinutes,
      }));
    }
    if (action === "anonymous") {
      if (!settings.allowAnonymous)
        throw new Error("Guest accounts are disabled.");
      if (bearer) {
        const current = await sessionUser(projectId, bearer);
        if (current.isAnonymous) return res.json(await createSession(current));
        throw new Error("Sign out before creating a guest account.");
      }
      if (!settings.signupEnabled)
        throw new Error("New accounts are disabled.");
      await (
        await import("../services/app-database/service.js")
      ).requireProjectBackend(projectId);
      return res.json(await createSession(await createNativeGuest(projectId)));
    }
    if (action === "verify_current_email")
      return res.json(
        await requestCurrentEmailVerification(
          project,
          bearer,
          req.body.callback,
        ),
      );
    if (action === "verify_current")
      return res.json(
        await confirmCurrentEmailVerification(
          projectId,
          req.body.token,
          req.body.code,
        ),
      );
    if (!settings.methods.includes("email"))
      throw new Error("Email sign-in is disabled.");
    if (action === "change_password")
      return res.json(await changePassword(projectId, bearer, req.body));
    if (action === "change_email")
      return res.json(await requestEmailChange(project, bearer, req.body));
    if (action === "email_change_old" || action === "email_change_new")
      return res.json(
        await confirmEmailChange(
          projectId,
          action,
          req.body.token,
          req.body.code,
        ),
      );
    if (action === "signup") {
      if (!settings.signupEnabled)
        throw new Error("New accounts are disabled.");
      if (!emailReady())
        throw new Error("Email delivery needs platform setup.");
      const email = emailAddress(req.body.email),
        passwordHash = await hashPassword(
          req.body.password,
          accountPolicy(settings),
        );
      const callback = (
        await appCallback(req.body.callback, project, ["verify"])
      ).toString();
      let user = await AppUser.findOne({ projectId, email });
      let created = false;
      let guest: any;
      if (bearer) {
        const current = await sessionUser(projectId, bearer);
        if (current.isAnonymous) guest = current;
      }
      if (guest) {
        if (!user)
          await sendAccountEmail(project, guest, "verify", callback, {
            passwordHash,
            name:
              typeof req.body.name === "string"
                ? req.body.name.slice(0, 200)
                : "",
            recipient: email,
            upgradeGuest: true,
          });
        return res.json({
          message:
            "If this email can be registered, a verification email is on its way. Existing accounts are never merged automatically.",
        });
      }
      if (!user) {
        try {
          user = await AppUser.create({
            projectId,
            email,
            passwordHash,
            name:
              typeof req.body.name === "string"
                ? req.body.name.slice(0, 200)
                : "",
            methods: ["email"],
          });
          created = true;
        } catch (error: any) {
          if (error.code !== 11000) throw error;
        }
      }
      if (created && !accountPolicy(settings).emailConfirmationRequired)
        return res.json(await createSession(user));
      if (
        user &&
        !user.emailVerifiedAt &&
        !user.identityVerifiedAt &&
        !user.suspendedAt
      )
        await sendAccountEmail(project, user, "verify", callback, {
          passwordHash,
          name:
            typeof req.body.name === "string"
              ? req.body.name.slice(0, 200)
              : "",
        });
      return res.json({
        message:
          "If this email can be registered, a verification email is on its way.",
      });
    }
    if (action === "login") {
      const user = await AppUser.findOne({
        projectId,
        email: emailAddress(req.body.email),
      }).select("+passwordHash");
      const valid = await checkPassword(req.body.password, user?.passwordHash);
      if (!valid || !(await appUserCanSignIn(user)))
        return res.status(401).json({
          error:
            "Sign-in failed. Check your email, password and verification email.",
        });
      return res.json(await createSession(user));
    }
    if (action === "forgot") {
      if (!emailReady())
        throw new Error("Email delivery needs platform setup.");
      const callback = (
        await appCallback(req.body.callback, project, ["reset"])
      ).toString();
      const user = await AppUser.findOne({
        projectId,
        email: emailAddress(req.body.email),
        methods: "email",
      });
      if (user?.emailVerifiedAt && !user.suspendedAt)
        await sendAccountEmail(project, user, "reset", callback);
      return res.json({
        message: "If the account is eligible, a reset email is on its way.",
      });
    }
    if (action === "verify" || action === "reset" || action === "invite") {
      if (!validOpaque(req.body.token)) throw new Error("Invalid email link.");
      const passwordHash =
        action === "verify"
          ? undefined
          : await hashPassword(req.body.password, accountPolicy(settings));
      const grant = await consumeEmailGrant(
        projectId,
        action,
        req.body.token,
        req.body.code,
      );
      if (!grant)
        throw new Error("This email link has expired or was already used.");
      if (action === "verify") {
        // Bind activation to the password from this signup attempt, not a password
        // chosen by somebody who previously registered the same unverified email.
        if (!grant.passwordHash)
          throw new Error("Request a new verification email.");
        const activated = await AppUser.findOneAndUpdate(
          {
            projectId,
            _id: grant.userId,
            emailVerifiedAt: null,
            identityVerifiedAt: null,
            suspendedAt: null,
            ...(grant.upgradeGuest
              ? { isAnonymous: true, guestExpiresAt: { $gt: new Date() } }
              : { isAnonymous: { $ne: true } }),
            $or: [
              { credentialRevision: grant.credentialRevision || 0 },
              ...(!grant.credentialRevision
                ? [{ credentialRevision: { $exists: false } }]
                : []),
            ],
          },
          {
            $set: {
              emailVerifiedAt: new Date(),
              passwordHash: grant.passwordHash,
              name: grant.name || "",
              methods: ["email"],
              credentialRevision: (grant.credentialRevision || 0) + 1,
              ...(grant.upgradeGuest
                ? {
                    email: emailAddress(grant.email),
                    isAnonymous: false,
                    guestExpiresAt: null,
                  }
                : {}),
            },
          },
          { returnDocument: "after" },
        );
        if (!activated)
          throw new Error(
            "This account is already verified or unavailable. Sign in again.",
          );
        await AppSession.deleteMany({ projectId, userId: activated._id });
        await AppAuthRequest.deleteMany({
          projectId,
          userId: activated._id,
        });
        return res.json(await createSession(activated));
      }
      let user = await AppUser.findOne({ projectId, _id: grant.userId });
      if (!user || user.suspendedAt) throw new Error("Account unavailable.");
      if ((user.credentialRevision || 0) !== (grant.credentialRevision || 0))
        throw new Error("This email link was revoked. Request a new link.");
      if (passwordHash) {
        const revision = user.credentialRevision || 0;
        user = await AppUser.findOneAndUpdate(
          {
            projectId,
            _id: user._id,
            suspendedAt: null,
            $or: [
              { credentialRevision: revision },
              ...(revision === 0
                ? [{ credentialRevision: { $exists: false } }]
                : []),
            ],
          },
          {
            $set: {
              passwordHash,
              credentialRevision: revision + 1,
              emailVerifiedAt: new Date(),
              methods: [...new Set([...user.methods, "email"])],
            },
          },
          { returnDocument: "after" },
        );
        if (!user)
          throw new Error("The account changed. Request a new email link.");
      }
      user.emailVerifiedAt = new Date();
      await user.save();
      // Password changes revoke every previous app session and pending email link.
      if (passwordHash) {
        await AppSession.deleteMany({ projectId, userId: user._id });
        await AppAuthRequest.deleteMany({ projectId, userId: user._id });
      }
      return res.json(await createSession(user));
    }
    throw new Error("Unknown account action.");
  }),
);
export default router;
