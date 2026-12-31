import {
  AppAuthRequest,
  AppAuthSettings,
  AppSession,
  AppUser,
} from "./store.js";
import {
  checkPassword,
  createSession,
  hashPassword,
  sessionUser,
} from "./accounts.js";
import { accountPolicy } from "./settings.js";
import { tokenHash } from "./policy.js";
import { AppDatabaseError } from "../app-database/config.js";

/** Revision fencing makes an interrupted revocation safe without a multi-store transaction. */
export async function changePassword(
  projectId: string,
  token: unknown,
  input: any,
) {
  const current = await sessionUser(projectId, token);
  const user = await AppUser.findOne({ projectId, _id: current._id }).select(
    "+passwordHash",
  );
  const policy = accountPolicy(await AppAuthSettings.findOne({ projectId }));
  const session = await AppSession.findOne({
    projectId,
    tokenHash: tokenHash(String(token)),
    expiresAt: { $gt: new Date() },
  });
  if (!session || !user || user.suspendedAt)
    throw new AppDatabaseError("Sign in again.", "APP_AUTH_REQUIRED", 401);
  if (
    policy.requireRecentLogin &&
    (!session.authenticatedAt ||
      Date.now() - new Date(session.authenticatedAt).getTime() >
        policy.recentLoginMinutes * 60_000)
  )
    throw new AppDatabaseError(
      "Sign in again before changing your password.",
      "APP_AUTH_RECENT_LOGIN_REQUIRED",
      401,
    );
  // Establishing an email password on a social account requires a verified email and a fresh social login.
  if (
    policy.requireCurrentPassword &&
    user.passwordHash &&
    !(await checkPassword(input.currentPassword, user.passwordHash))
  )
    throw new AppDatabaseError("The current password is incorrect.");
  if (!user.emailVerifiedAt)
    throw new AppDatabaseError("Verify your email before setting a password.");
  const passwordHash = await hashPassword(input.password, policy);
  const revision = user.credentialRevision || 0;
  const updated = await AppUser.findOneAndUpdate(
    {
      projectId,
      _id: user._id,
      suspendedAt: null,
      $or: [
        { credentialRevision: revision },
        ...(revision === 0 ? [{ credentialRevision: { $exists: false } }] : []),
      ],
    },
    {
      $set: {
        passwordHash,
        credentialRevision: revision + 1,
        methods: [...new Set([...user.methods, "email"])],
      },
    },
    { returnDocument: "after" },
  );
  if (!updated)
    throw new AppDatabaseError(
      "The account changed. Sign in again before retrying.",
      "APP_AUTH_ACCOUNT_CONFLICT",
      409,
    );
  await AppSession.deleteMany({ projectId, userId: user._id });
  await AppAuthRequest.deleteMany({ projectId, userId: user._id });
  return createSession(updated);
}
