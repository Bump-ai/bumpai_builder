import {
  AppUser,
  AppSession,
  AppAuthRequest,
  AppAuthSettings,
} from "./store.js";
import { publicUser, emailAddress } from "./accounts.js";
import { emailReady, sendAccountEmail } from "./email.js";
import { AppDatabaseError } from "../app-database/config.js";
import { randomUUID } from "node:crypto";
import {
  AppAuthUiIntent,
  AppAuthStorage,
} from "../../models/AppDatabase.mongoose.js";
import { assertAccountDeletionAllowed } from "../app-database/account-recovery.js";
import { accountPolicy, validateAccountPolicy } from "./settings.js";
export function providerAvailability() {
  return {
    email: emailReady(),
    google: Boolean(
      process.env.APP_AUTH_GOOGLE_CLIENT_ID &&
        process.env.APP_AUTH_GOOGLE_CLIENT_SECRET,
    ),
    bump: true,
    apple: Boolean(
      process.env.APP_AUTH_APPLE_CLIENT_ID &&
        process.env.APP_AUTH_APPLE_TEAM_ID &&
        process.env.APP_AUTH_APPLE_KEY_ID &&
        process.env.APP_AUTH_APPLE_PRIVATE_KEY,
    ),
    microsoft: Boolean(
      process.env.APP_AUTH_MICROSOFT_CLIENT_ID &&
        process.env.APP_AUTH_MICROSOFT_CLIENT_SECRET,
    ),
  };
}
export async function appUserDetail(projectId: string, userId: string) {
  if (!/^[a-f0-9]{24}$/.test(userId))
    throw new AppDatabaseError("Use a valid app-user ID.");
  const user = await AppUser.findOne({ projectId, _id: userId });
  if (!user)
    throw new AppDatabaseError(
      "App user not found.",
      "APP_AUTH_USER_NOT_FOUND",
      404,
    );
  const settings = await AppAuthSettings.findOne({ projectId });
  return {
    ...publicUser(user),
    updatedAt: user.updatedAt ?? null,
    invitedAt: user.invitedAt ?? null,
    confirmationSentAt: user.confirmationSentAt ?? null,
    confirmedAt: user.emailVerifiedAt ?? user.identityVerifiedAt ?? null,
    suspendedAt: user.suspendedAt ?? null,
    isAnonymous: Boolean(user.isAnonymous),
    guestExpiresAt: user.guestExpiresAt ?? null,
    activeSessions: await AppSession.countDocuments({
      projectId,
      userId: user._id,
      expiresAt: { $gt: new Date() },
    }),
    providers: Object.keys(providerAvailability()).map((method) => ({
      method,
      enabled: Boolean(settings?.methods.includes(method)),
      linked: user.methods.includes(method),
    })),
  };
}
export async function configureAppAuth(
  projectId: string,
  input: any,
  enqueueUiIntent = false,
) {
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input).some(
      (key) =>
        ![
          "methods",
          "signupEnabled",
          "accountPolicy",
          "expectedRevision",
          "allowAnonymous",
        ].includes(key),
    )
  )
    throw new AppDatabaseError(
      "Provide supported authentication settings. Provider secrets are not accepted.",
    );
  const available = providerAvailability(),
    changes: any = {};
  if (input.methods !== undefined) {
    if (
      !Array.isArray(input.methods) ||
      input.methods.length > 5 ||
      new Set(input.methods).size !== input.methods.length ||
      input.methods.some((method: string) => !Object.hasOwn(available, method))
    )
      throw new AppDatabaseError(
        "Choose Email, Google, Bump AI, Apple or Microsoft.",
      );
    const unavailable = input.methods.filter(
      (method: keyof typeof available) => !available[method],
    );
    if (unavailable.length)
      throw new AppDatabaseError(
        `Platform configuration is required for ${unavailable.join(", ")}. Credentials belong in the operator secret store.`,
        "APP_AUTH_CONFIGURATION_REQUIRED",
        409,
      );
    changes.methods = input.methods;
  }
  if (input.signupEnabled !== undefined) {
    if (typeof input.signupEnabled !== "boolean")
      throw new AppDatabaseError("signupEnabled must be a boolean.");
    changes.signupEnabled = input.signupEnabled;
  }
  if (input.allowAnonymous !== undefined) {
    if (typeof input.allowAnonymous !== "boolean")
      throw new AppDatabaseError("allowAnonymous must be a boolean.");
    changes.allowAnonymous = input.allowAnonymous;
  }
  if (input.accountPolicy !== undefined)
    changes.accountPolicy = validateAccountPolicy(input.accountPolicy);
  if (!Object.keys(changes).length)
    throw new AppDatabaseError("Choose a setting to change.");
  const previous = await AppAuthSettings.findOne({ projectId });
  if (input.accountPolicy !== undefined)
    changes.accountPolicy = validateAccountPolicy({
      ...accountPolicy(previous),
      ...input.accountPolicy,
    });
  const revision = previous?.configRevision || 0;
  if (
    input.expectedRevision !== undefined &&
    (!Number.isInteger(input.expectedRevision) ||
      input.expectedRevision !== revision)
  )
    throw new AppDatabaseError(
      "Sign-in settings changed in another tab. Refresh and try again.",
      "APP_AUTH_SETTINGS_CONFLICT",
      409,
    );
  const nextMethods: string[] = changes.methods || previous?.methods || [];
  const labels: Record<string, string> = {
    email: "email/password",
    google: "Google",
    bump: "Bump AI",
    apple: "Apple",
    microsoft: "Microsoft",
  };
  const lines = Object.keys(labels)
    .filter(
      (method) =>
        Boolean(previous?.methods.includes(method)) !==
        nextMethods.includes(method),
    )
    .map(
      (method) =>
        `${nextMethods.includes(method) ? "Add" : "Remove"} ${method === "email" ? "the email/password sign-in form" : `the ${labels[method]} sign-in button`} ${nextMethods.includes(method) ? "to" : "from"} my app.`,
    );
  if (["google", "bump"].some(method => Boolean(previous?.methods.includes(method)) !== nextMethods.includes(method)))
    lines.push("Update Sign-in methods in the protected account settings to reflect enabled Google and Bump AI options, using the maintained linkSignInMethod flow.");
  if (
    changes.allowAnonymous !== undefined &&
    Boolean(previous?.allowAnonymous) !== changes.allowAnonymous
  )
    lines.push(
      `${changes.allowAnonymous ? "Add" : "Remove"} the Continue as guest option. Use the maintained native anonymous account flow; guests need explicitly allowed table policies and retain ownership when upgrading through verified email. Do not simulate guest sessions or merge an existing member by email.`,
    );
  if (
    changes.accountPolicy &&
    [
      "emailDelivery",
      "emailOtpDigits",
      "passwordMinLength",
      "secureEmailChange",
      "emailConfirmationRequired",
    ].some(
      (key) =>
        (changes.accountPolicy as any)[key] !==
        (accountPolicy(previous) as any)[key],
    )
  )
    lines.push(
      "Update my account pages for the configured email proof, password policy and secure email-change flow. Upgrade the maintained client with setup_app_auth restoreMaintainedClient: true, adapt preserved AuthProvider/AuthPage state and code inputs, and connect AccountSettings to the protected account route.",
    );
  const intent =
    enqueueUiIntent && lines.length
      ? {
          id: randomUUID(),
          revision: revision + 1,
          prompt: `${lines.join("\n")}\nPreserve the enabled methods in Users settings (${nextMethods.join(", ") || "none"}). Use setup_app_auth with restoreMaintainedClient: true to update the maintained integration and adapt preserved provider/page state and presentation, then build_project. Never re-enable a disabled provider.`,
        }
      : undefined;
  const data = {
    ...changes,
    configRevision: revision + 1,
    ...(intent ? { uiIntent: intent } : {}),
  };
  if (!previous)
    await AppAuthSettings.create({
      projectId,
      signupEnabled: true,
      methods: [],
      ...data,
    });
  else {
    const result = await AppAuthSettings.updateOne(
      {
        projectId,
        $or: [
          { configRevision: revision },
          ...(revision === 0 ? [{ configRevision: { $exists: false } }] : []),
        ],
      },
      { $set: data },
    );
    if (result.matchedCount !== 1)
      throw new AppDatabaseError(
        "Sign-in settings changed in another tab. Refresh and try again.",
        "APP_AUTH_SETTINGS_CONFLICT",
        409,
      );
  }
  const settings = await AppAuthSettings.findOne({ projectId });
  return {
    methods: settings.methods,
    signupEnabled: settings.signupEnabled,
    allowAnonymous: Boolean(settings.allowAnonymous),
    accountPolicy: accountPolicy(settings),
    configRevision: settings.configRevision,
    available,
    ...(intent ? { intent } : {}),
  };
}
export async function pendingAuthUiIntent(projectId: string) {
  // The settings document is the durable outbox. Reconcile after crashes between stores.
  const settings = await AppAuthSettings.findOne({ projectId });
  const intent = settings?.uiIntent;
  if (intent) {
    try {
      await AppAuthUiIntent.updateOne(
        {
          projectId,
          $or: [{ revision: { $lt: intent.revision } }, { id: intent.id }],
        },
        {
          $setOnInsert: {
            projectId,
            id: intent.id,
            revision: intent.revision,
            prompt: intent.prompt,
            status: "pending",
          },
        },
        { upsert: true },
      );
    } catch (error: any) {
      if (error.code !== 11000) throw error;
    }
    await AppAuthUiIntent.updateOne(
      { projectId, revision: { $lt: intent.revision } },
      { $set: { ...intent, status: "pending" } },
    );
  }
  return AppAuthUiIntent.findOne({ projectId, status: { $ne: "applied" } })
    .select("id revision prompt status -_id")
    .lean();
}
export async function claimAuthUiIntent(
  projectId: string,
  id: string,
  retry = false,
) {
  await pendingAuthUiIntent(projectId);
  const intent = await AppAuthUiIntent.findOneAndUpdate(
    { projectId, id, status: retry ? "dispatched" : "pending" },
    { $set: { status: "dispatched" } },
    { returnDocument: "after" },
  )
    .select("id revision prompt status -_id")
    .lean();
  if (!intent)
    throw new AppDatabaseError(
      "This sign-in update was already dispatched or superseded. Refresh the panel.",
      "APP_AUTH_INTENT_CONFLICT",
      409,
    );
  return intent;
}
export async function manageAppUsers(project: any, input: any) {
  const projectId = String(project._id);
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input).some(
      (key) => !["action", "userId", "email", "limit", "offset"].includes(key),
    )
  )
    throw new AppDatabaseError(
      "Provide a supported account action and exact user identity.",
    );
  if (input.action === "list") {
    const limit = input.limit ?? 25,
      offset = input.offset ?? 0;
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > 10000
    )
      throw new AppDatabaseError("Use limit 1–100 and a valid offset.");
    const filter = {
      projectId,
      ...(input.email ? { email: emailAddress(input.email) } : {}),
    };
    return {
      users: (
        await AppUser.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(offset)
          .limit(limit)
      ).map(publicUser),
      total: await AppUser.countDocuments(filter),
    };
  }
  if (input.action === "invite") {
    const email = emailAddress(input.email);
    const settings = await AppAuthSettings.findOne({ projectId });
    if (
      !settings?.methods.includes("email") ||
      !emailReady() ||
      !project.publishedUrl ||
      project.publishVisibility !== "public"
    )
      throw new AppDatabaseError(
        "Enable email and publish the app publicly before inviting users.",
      );
    let user = await AppUser.findOne({ projectId, email });
    if (user?.emailVerifiedAt || user?.suspendedAt)
      throw new AppDatabaseError("An account already uses this email.");
    user ||= await AppUser.create({ projectId, email, methods: ["email"] });
    await sendAccountEmail(
      project,
      user,
      "invite",
      `${new URL(project.publishedUrl).origin}/?bump_auth=invite`,
    );
    return { user: publicUser(user), invited: true };
  }
  if (!/^[a-f0-9]{24}$/.test(String(input.userId)))
    throw new AppDatabaseError("Use the exact app user ID returned by list.");
  const filter = { projectId, _id: input.userId };
  const user = await AppUser.findOne(filter);
  if (!user)
    throw new AppDatabaseError(
      "App user not found.",
      "APP_AUTH_USER_NOT_FOUND",
      404,
    );
  if (input.action === "get")
    return { user: await appUserDetail(projectId, String(user._id)) };
  if (
    !["suspend", "restore", "revoke_sessions", "delete"].includes(input.action)
  )
    throw new AppDatabaseError(
      "Choose list, get, invite, suspend, restore, revoke_sessions or delete.",
    );
  if (input.action === "restore") {
    user.suspendedAt = null;
    await user.save();
    return { user: publicUser(user) };
  }
  // Fence old sessions even if process interruption prevents physical deletion.
  if (
    input.action === "delete" &&
    (await AppAuthStorage.exists({ projectId, storage: "postgres" }))
  )
    await assertAccountDeletionAllowed(projectId, String(user._id));
  const revision = user.credentialRevision || 0;
  const fenced = await AppUser.findOneAndUpdate(
    {
      ...filter,
      $or: [
        { credentialRevision: revision },
        ...(revision === 0 ? [{ credentialRevision: { $exists: false } }] : []),
      ],
    },
    {
      $set: {
        credentialRevision: revision + 1,
        ...(["suspend", "delete"].includes(input.action)
          ? { suspendedAt: new Date() }
          : {}),
      },
    },
    { returnDocument: "after" },
  );
  if (!fenced)
    throw new AppDatabaseError(
      "Account changed. Refresh before retrying.",
      "APP_AUTH_ACCOUNT_CONFLICT",
      409,
    );
  await AppSession.deleteMany({ projectId, userId: user._id });
  await AppAuthRequest.deleteMany({ projectId, userId: user._id });
  if (input.action === "delete") {
    try {
      await AppUser.deleteOne(filter);
    } catch (error) {
      if ((error as { code?: string }).code === "23503")
        throw new AppDatabaseError(
          "Account retained because required app records now reference it. Sign-in was suspended and sessions revoked during deletion; reconcile the records or explicitly restore account access.",
          "APP_AUTH_ACCOUNT_REFERENCED",
          409,
        );
      throw error;
    }
    return {
      deleted: true,
      userId: input.userId,
      relatedData:
        "Application records were preserved. They retain the former user ID; a new signup receives a different ID and cannot inherit them.",
    };
  }
  return { user: publicUser(fenced), sessionsRevoked: true };
}
