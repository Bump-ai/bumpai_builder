import express from "express";
import rateLimit from "express-rate-limit";
import {
  AppAuthSettings,
  AppUser,
  AppSession,
  AppDevMail,
} from "../services/app-auth/store.js";
import {
  emailAddress,
  hashPassword,
  publicUser,
} from "../services/app-auth/accounts.js";
import {
  emailReady,
  localMail,
  sendAccountEmail,
} from "../services/app-auth/email.js";
import {
  googleCallbackUri,
  previewOrigin,
} from "../services/app-auth/policy.js";
import { googleReady } from "./appAuthRoutes.js";
import { accountPolicy } from "../services/app-auth/settings.js";
import {
  configureAppAuth,
  manageAppUsers,
  providerAvailability,
  pendingAuthUiIntent,
  claimAuthUiIntent,
  appUserDetail,
} from "../services/app-auth/management.js";
const router = express.Router({ mergeParams: true });
router.use(
  rateLimit({
    windowMs: 60_000,
    limit: 60,
    keyGenerator: (req) => req.userId!,
  }),
);
router.use((req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!["owner", "admin"].includes(req.userProjectRole || ""))
    return res.status(403).json({
      error: "Only project owners and workspace admins can manage app users.",
    });
  next();
});
const run =
  (fn: (req: express.Request, res: express.Response) => Promise<unknown>) =>
  async (req: express.Request, res: express.Response) => {
    try {
      await fn(req, res);
    } catch (error: any) {
      res.status(error.statusCode || 400).json({
        error:
          error.code === 11000
            ? "An account already uses this email."
            : error.name === "Error"
              ? error.message
              : "User management could not complete the request.",
      });
    }
  };
router.get(
  "/settings",
  run(async (req, res) => {
    const settings = await AppAuthSettings.findOne({
      projectId: req.project._id,
    });
    res.json({
      methods: settings?.methods || [],
      signupEnabled: settings?.signupEnabled ?? true,
      allowAnonymous: Boolean(settings?.allowAnonymous),
      accountPolicy: accountPolicy(settings),
      configRevision: settings?.configRevision || 0,
      available: providerAvailability(),
      localInbox: localMail(),
      googleCallback: googleCallbackUri(),
      intent: await pendingAuthUiIntent(String(req.project._id)),
    });
  }),
);
router.patch(
  "/settings",
  run(async (req, res) => {
    const { methods, signupEnabled } = req.body || {};
    if (
      !Array.isArray(methods) ||
      methods.length > 5 ||
      new Set(methods).size !== methods.length ||
      methods.some(
        (method) =>
          !["email", "google", "bump", "apple", "microsoft"].includes(method),
      ) ||
      typeof signupEnabled !== "boolean"
    )
      throw new Error("Choose valid sign-in settings.");
    if (methods.includes("google") && !googleReady())
      throw new Error(
        "Google OAuth credentials are not configured for this environment.",
      );
    if (methods.includes("email") && !emailReady())
      throw new Error(
        "Resend email delivery is not configured for this environment.",
      );
    const result = await configureAppAuth(
      String(req.project._id),
      {
        methods,
        signupEnabled,
        ...(req.body.allowAnonymous !== undefined
          ? { allowAnonymous: req.body.allowAnonymous }
          : {}),
        ...(req.body.accountPolicy !== undefined
          ? { accountPolicy: req.body.accountPolicy }
          : {}),
        ...(req.body.expectedRevision !== undefined
          ? { expectedRevision: req.body.expectedRevision }
          : {}),
      },
      true,
    );
    res.json({ success: true, ...result });
  }),
);
router.post(
  "/settings/intent/:intentId/claim",
  run(async (req, res) => {
    res.json({
      intent: await claimAuthUiIntent(
        String(req.project._id),
        String(req.params.intentId),
        req.body?.retry === true,
      ),
    });
  }),
);
router.get(
  "/",
  run(async (req, res) => {
    const page = Number(req.query.page || 1),
      perPage = Number(req.query.perPage || 25),
      days = Number(req.query.days || 7);
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      page > 10000 ||
      ![7, 30, 90].includes(days) ||
      ![10, 25, 50, 100].includes(perPage) ||
      (page - 1) * perPage > 10000
    )
      throw new Error("Choose a valid page and period.");
    const search =
      typeof req.query.search === "string"
        ? req.query.search.slice(0, 200).trim()
        : "";
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const query = {
      projectId: req.project._id,
      ...(search
        ? {
            $or: [
              { email: { $regex: escaped, $options: "i" } },
              { name: { $regex: escaped, $options: "i" } },
              ...(/^[a-f0-9]{24}$/.test(search) ? [{ _id: search }] : []),
            ],
          }
        : {}),
    };
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    start.setUTCDate(start.getUTCDate() - days + 1);
    const [users, total, counts] = await Promise.all([
      AppUser.find(query)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * perPage)
        .limit(perPage),
      AppUser.countDocuments(query),
      AppUser.aggregate([
        { $match: { projectId: req.project._id, createdAt: { $gte: start } } },
        {
          $group: {
            _id: {
              $dateToString: {
                format: "%Y-%m-%d",
                date: "$createdAt",
                timezone: "UTC",
              },
            },
            count: { $sum: 1 },
          },
        },
      ]),
    ]);
    const buckets = Array.from({ length: days }, (_, i) => {
      const date = new Date(start.getTime() + i * 86400000)
        .toISOString()
        .slice(0, 10);
      return {
        date,
        count: counts.find((row: any) => row._id === date)?.count || 0,
      };
    });
    res.json({
      users: users.map(publicUser),
      total,
      page,
      perPage,
      buckets,
    });
  }),
);
router.post(
  "/",
  rateLimit({ windowMs: 60_000, limit: 5, keyGenerator: (req) => req.userId! }),
  run(async (req, res) => {
    const email = emailAddress(req.body?.email);
    const mode = req.body?.mode;
    if (!["invite", "create"].includes(mode))
      throw new Error("Choose invitation or direct creation.");
    const settings = await AppAuthSettings.findOne({
      projectId: req.project._id,
    });
    if (!settings?.methods.includes("email"))
      throw new Error("Enable email sign-in first.");
    if (mode === "invite" && !emailReady())
      throw new Error("Email delivery is not configured.");
    const invitationOrigin =
      mode === "invite"
        ? req.project.publishedUrl
          ? new URL(req.project.publishedUrl).origin
          : localMail()
            ? previewOrigin(String(req.project._id))
            : null
        : null;
    if (
      mode === "invite" &&
      (!invitationOrigin ||
        (!localMail() && req.project.publishVisibility !== "public"))
    )
      throw new Error("Publish this app publicly before sending invitations.");
    const passwordHash =
      mode === "create"
        ? await hashPassword(req.body.password, accountPolicy(settings))
        : undefined;
    let user = await AppUser.findOne({ projectId: req.project._id, email });
    if (user && (mode === "create" || user.emailVerifiedAt || user.suspendedAt))
      throw new Error("An account already uses this email.");
    if (!user)
      user = await AppUser.create({
        projectId: req.project._id,
        email,
        name:
          typeof req.body.name === "string" ? req.body.name.slice(0, 200) : "",
        passwordHash,
        methods: ["email"],
        ...(mode === "create" ? { emailVerifiedAt: new Date() } : {}),
      });
    if (mode === "invite") {
      await sendAccountEmail(
        req.project,
        user,
        "invite",
        `${invitationOrigin}/?bump_auth=invite`,
      );
    }
    res.status(201).json({ user: publicUser(user) });
  }),
);
router.patch(
  "/:userId/access",
  run(async (req, res) => {
    if (
      typeof req.body?.suspended !== "boolean" ||
      !/^[a-f0-9]{24}$/.test(String(req.params.userId))
    )
      throw new Error("Invalid user access setting.");
    res.json(
      await manageAppUsers(req.project, {
        action: req.body.suspended ? "suspend" : "restore",
        userId: String(req.params.userId),
      }),
    );
  }),
);
router.delete(
  "/:userId",
  run(async (req, res) => {
    res.json(
      await manageAppUsers(req.project, {
        action: "delete",
        userId: req.params.userId,
      }),
    );
  }),
);
router.get(
  "/inbox",
  run(async (req, res) => {
    if (!localMail()) return res.sendStatus(404);
    res.json({
      messages: await AppDevMail.find({
        projectId: req.project._id,
        expiresAt: { $gt: new Date() },
      })
        .sort({ createdAt: -1 })
        .limit(20)
        .select("recipient subject text createdAt"),
    });
  }),
);
router.get(
  "/:userId",
  run(async (req, res) =>
    res.json({
      user: await appUserDetail(
        String(req.project._id),
        String(req.params.userId),
      ),
    }),
  ),
);
router.post(
  "/:userId/revoke-sessions",
  run(async (req, res) =>
    res.json(
      await manageAppUsers(req.project, {
        action: "revoke_sessions",
        userId: String(req.params.userId),
      }),
    ),
  ),
);
export default router;
