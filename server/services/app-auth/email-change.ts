import { randomUUID } from "node:crypto";
import {
  AppAuthRequest,
  AppAuthSettings,
  AppSession,
  AppUser,
} from "./store.js";
import { sessionUser, emailAddress, checkPassword } from "./accounts.js";
import { tokenHash, opaqueToken, appCallback } from "./policy.js";
import { accountPolicy } from "./settings.js";
import { sendAccountEmail } from "./email.js";
import { consumeEmailGrant } from "./grants.js";
export async function requestEmailChange(
  project: any,
  token: unknown,
  input: any,
) {
  const projectId = String(project._id),
    current = await sessionUser(projectId, token),
    user = await AppUser.findOne({ projectId, _id: current._id }).select(
      "+passwordHash",
    );
  if (!user?.emailVerifiedAt)
    throw new Error("Verify your current email before changing it.");
  const settings = await AppAuthSettings.findOne({ projectId }),
    policy = accountPolicy(settings),
    session = await AppSession.findOne({
      projectId,
      tokenHash: tokenHash(String(token)),
      expiresAt: { $gt: new Date() },
    });
  if (
    !session?.authenticatedAt ||
    Date.now() - new Date(session.authenticatedAt).getTime() >
      policy.recentLoginMinutes * 60_000
  )
    throw new Error("Sign in again before changing your email.");
  if (
    user.passwordHash &&
    !(await checkPassword(input.currentPassword, user.passwordHash))
  )
    throw new Error("The current password is incorrect.");
  const newEmail = emailAddress(input.email);
  if (newEmail === user.email)
    throw new Error("Choose a different email address.");
  if (await AppUser.findOne({ projectId, email: newEmail }))
    throw new Error("An account already uses this email address.");
  const destination = await appCallback(input.callback, project, [
    "email_change_new",
  ]);
  const changeId = randomUUID(),
    expiresAt = new Date(Date.now() + policy.emailLinkMinutes * 60_000);
  await AppAuthRequest.create({
    projectId,
    userId: user._id,
    tokenHash: tokenHash(opaqueToken()),
    phase: "email_change",
    changeId,
    oldEmail: user.email,
    newEmail,
    requireOld: policy.secureEmailChange,
    credentialRevision: user.credentialRevision || 0,
    expiresAt,
  });
  try {
    if (policy.secureEmailChange) {
      const old = new URL(destination);
      old.searchParams.set("bump_auth", "email_change_old");
      await sendAccountEmail(
        project,
        user,
        "email_change_old",
        old.toString(),
        { changeId, recipient: user.email, newEmail },
      );
    }
    await sendAccountEmail(
      project,
      user,
      "email_change_new",
      destination.toString(),
      { changeId, recipient: newEmail, newEmail },
    );
  } catch (error) {
    await AppAuthRequest.deleteMany({ projectId, changeId });
    throw error;
  }
  return {
    message: policy.secureEmailChange
      ? "Confirm this change from both your current and new inboxes. Your email stays unchanged until both confirmations finish."
      : "Confirm your new inbox to finish changing your email.",
  };
}
export async function confirmEmailChange(
  projectId: string,
  phase: "email_change_old" | "email_change_new",
  token: unknown,
  code: unknown,
) {
  const grant = await consumeEmailGrant(projectId, phase, token, code);
  if (!grant.changeId) throw new Error("Invalid email-change link.");
  const filter = {
    projectId,
    changeId: grant.changeId,
    phase: "email_change",
    userId: grant.userId,
    expiresAt: { $gt: new Date() },
  };
  const root = await AppAuthRequest.findOneAndUpdate(
    filter,
    {
      $set: {
        [phase === "email_change_old" ? "oldConfirmedAt" : "newConfirmedAt"]:
          new Date(),
      },
    },
    { returnDocument: "after" },
  );
  if (!root) throw new Error("The email change expired or was revoked.");
  if (!root.newConfirmedAt || (root.requireOld && !root.oldConfirmedAt))
    return {
      completed: false,
      message:
        "This inbox is confirmed. Confirm the other inbox to finish the email change.",
    };
  const revision = root.credentialRevision || 0;
  const updated = await AppUser.findOneAndUpdate(
    {
      projectId,
      _id: root.userId,
      email: root.oldEmail,
      suspendedAt: null,
      $or: [
        { credentialRevision: revision },
        ...(revision === 0 ? [{ credentialRevision: { $exists: false } }] : []),
      ],
    },
    {
      $set: {
        email: root.newEmail,
        emailVerifiedAt: new Date(),
        credentialRevision: revision + 1,
      },
    },
    { returnDocument: "after" },
  );
  if (!updated)
    throw new Error("The account changed. Start a new email-change request.");
  await AppSession.deleteMany({ projectId, userId: root.userId });
  await AppAuthRequest.deleteMany({ projectId, userId: root.userId });
  return {
    completed: true,
    message:
      "Your email was changed. Sign in again with your new email address.",
  };
}
