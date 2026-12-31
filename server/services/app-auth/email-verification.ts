import { AppAuthRequest, AppSession, AppUser } from "./store.js";
import { sessionUser } from "./accounts.js";
import { sendAccountEmail } from "./email.js";
import { appCallback } from "./policy.js";
import { consumeEmailGrant } from "./grants.js";
export async function requestCurrentEmailVerification(
  project: any,
  token: unknown,
  callback: unknown,
) {
  const user = await sessionUser(String(project._id), token);
  if (user.isAnonymous)
    throw new Error(
      "Upgrade your guest account through verified signup instead.",
    );
  if (user.emailVerifiedAt)
    return { message: "Your email is already verified." };
  const url = await appCallback(callback, project, ["verify_current"]);
  await sendAccountEmail(project, user, "verify_current", url.toString());
  return {
    message:
      "A confirmation email is on its way. Your existing sign-in method is preserved.",
  };
}
export async function confirmCurrentEmailVerification(
  projectId: string,
  token: unknown,
  code: unknown,
) {
  const grant = await consumeEmailGrant(
      projectId,
      "verify_current",
      token,
      code,
    ),
    revision = grant.credentialRevision || 0;
  const updated = await AppUser.findOneAndUpdate(
    {
      projectId,
      _id: grant.userId,
      email: grant.email,
      isAnonymous: { $ne: true },
      suspendedAt: null,
      $or: [
        { credentialRevision: revision },
        ...(revision === 0 ? [{ credentialRevision: { $exists: false } }] : []),
      ],
    },
    { $set: { emailVerifiedAt: new Date(), credentialRevision: revision + 1 } },
    { returnDocument: "after" },
  );
  if (!updated)
    throw new Error("The account changed. Request a new verification email.");
  await AppSession.deleteMany({ projectId, userId: grant.userId });
  await AppAuthRequest.deleteMany({ projectId, userId: grant.userId });
  // Proving an address never grants access to a provider-only account or creates a password method.
  return {
    completed: true,
    message:
      "Email verified. Sign in again using your existing sign-in method.",
  };
}
