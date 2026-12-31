import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { AppUser, AppSession, AppAuthSettings } from "./store.js";
import { opaqueToken, tokenHash } from "./policy.js";
import {
  validatePassword,
  defaultAccountPolicy,
  type AccountPolicy,
  accountPolicy as accountPolicyValue,
} from "./settings.js";
import { rejectBreachedPassword } from "./breached-passwords.js";
import { AppDatabaseError } from "../app-database/config.js";
export function emailAddress(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > 254 ||
    !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value.trim())
  )
    throw new Error("Enter a valid email address.");
  return value.trim().toLowerCase();
}
export function passwordValue(value: unknown): string {
  return validatePassword(value);
}
const derive = (password: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, result) => (error ? reject(error) : resolve(result)),
    ),
  );
export async function hashPassword(
  value: unknown,
  policy: AccountPolicy = defaultAccountPolicy,
) {
  const password = validatePassword(value, policy);
  if (policy.checkBreachedPasswords) await rejectBreachedPassword(password);
  const salt = randomBytes(16).toString("hex");
  return `scrypt1:${salt}:${(await derive(password, salt)).toString("hex")}`;
}
export async function checkPassword(value: unknown, encoded?: string) {
  if (typeof value !== "string" || value.length > 128) return false;
  const [version, salt, digest] = (encoded || "").split(":");
  const valid =
    version === "scrypt1" &&
    /^[a-f0-9]{32}$/.test(salt || "") &&
    /^[a-f0-9]{128}$/.test(digest || "");
  const result = await derive(
    value,
    valid ? salt : "00000000000000000000000000000000",
  );
  return valid && timingSafeEqual(result, Buffer.from(digest, "hex"));
}
export function publicUser(user: any) {
  return {
    id: String(user._id),
    email: user.email || "",
    name: user.name || (user.isAnonymous ? "Anonymous user" : ""),
    isAnonymous: Boolean(user.isAnonymous),
    methods: user.methods || [],
    createdAt: user.createdAt,
    lastSignInAt: user.lastSignInAt || null,
    verified: Boolean(user.emailVerifiedAt),
    suspended: Boolean(user.suspendedAt),
  };
}
export async function createSession(user: any) {
  if (!(await appUserCanSignIn(user)))
    throw new Error("This account cannot sign in.");
  const token = opaqueToken();
  const expiresAt = new Date(
    Date.now() + (user.isAnonymous ? 30 : 7) * 86400000,
  );
  await AppSession.create({
    projectId: user.projectId,
    userId: user._id,
    tokenHash: tokenHash(token),
    expiresAt,
    authenticatedAt: new Date(),
    credentialRevision: user.credentialRevision || 0,
  });
  user.lastSignInAt = new Date();
  await user.save();
  return { token, expiresAt, user: publicUser(user) };
}
export async function sessionUser(projectId: string, token: unknown) {
  if (typeof token !== "string" || !/^[\w-]{43}$/.test(token))
    throw new AppDatabaseError("Sign in again.", "APP_AUTH_REQUIRED", 401);
  const session = await AppSession.findOne({
    projectId,
    tokenHash: tokenHash(token),
    expiresAt: { $gt: new Date() },
  });
  const user =
    session && (await AppUser.findOne({ _id: session.userId, projectId }));
  if (
    !(await appUserCanSignIn(user)) ||
    (session.credentialRevision || 0) !== (user.credentialRevision || 0)
  )
    throw new AppDatabaseError("Sign in again.", "APP_AUTH_REQUIRED", 401);
  if (user.isAnonymous) {
    const next = new Date(Date.now() + 30 * 86400000);
    if (new Date(user.guestExpiresAt).getTime() < Date.now() + 29 * 86400000) {
      await AppUser.updateOne(
        {
          projectId,
          _id: user._id,
          isAnonymous: true,
          credentialRevision: user.credentialRevision || 0,
          guestExpiresAt: user.guestExpiresAt,
        },
        { $set: { guestExpiresAt: next } },
      );
      user.guestExpiresAt = next;
    }
    if (new Date(session.expiresAt).getTime() < Date.now() + 29 * 86400000)
      await AppSession.updateOne(
        { projectId, _id: session._id, expiresAt: session.expiresAt },
        { $set: { expiresAt: next } },
      );
  }
  return user;
}
export async function appUserCanSignIn(user: any) {
  if (!user || user.suspendedAt) return false;
  if (user.isAnonymous) {
    if (
      !user.guestExpiresAt ||
      new Date(user.guestExpiresAt).getTime() <= Date.now()
    )
      return false;
    return Boolean(
      (await AppAuthSettings.findOne({ projectId: user.projectId }))
        ?.allowAnonymous,
    );
  }
  if (user.emailVerifiedAt || user.identityVerifiedAt) return true;
  return Boolean(
    user.methods?.includes("email") &&
    !accountPolicyValue(
      await AppAuthSettings.findOne({ projectId: user.projectId }),
    ).emailConfirmationRequired,
  );
}
export async function socialUser(
  projectId: string,
  method: "bump" | "google" | "apple" | "microsoft",
  identity: {
    subject: string;
    email: string;
    name: string;
    emailVerified?: boolean;
  },
  signupEnabled: boolean,
) {
  const field = {
    bump: "bumpSubject",
    google: "googleSubject",
    apple: "appleSubject",
    microsoft: "microsoftSubject",
  }[method];
  let user = await AppUser.findOne({ projectId, [field]: identity.subject });
  if (user) return user;
  if (!signupEnabled) throw new Error("New accounts are disabled.");
  // Do not link an established account solely by a matching email address.
  try {
    user = await AppUser.create({
      projectId,
      email: emailAddress(identity.email),
      name: identity.name.slice(0, 200),
      [field]: identity.subject,
      ...(identity.emailVerified === false
        ? { identityVerifiedAt: new Date() }
        : { emailVerifiedAt: new Date() }),
      methods: [method],
    });
  } catch (error: any) {
    if (error.code === 11000) {
      user = await AppUser.findOne({ projectId, [field]: identity.subject });
      if (user) return user;
      throw new Error(
        method === "bump" || method === "google"
          ? "An account already uses this email. Sign in with its existing method, then link this provider in Account settings if available."
          : "An account already uses this email. Sign in with its existing method.",
      );
    }
    throw error;
  }
  return user;
}
