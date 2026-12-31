import { AppAuthRequest } from "./store.js";
import { checkPassword } from "./accounts.js";
import { tokenHash, validOpaque } from "./policy.js";
/** Numeric proof is salted/scrypt-hashed and bound to an unguessable flow, with a replica-safe attempt budget. */
export async function consumeEmailGrant(
  projectId: string,
  phase: string,
  token: unknown,
  code: unknown,
) {
  if (!validOpaque(token)) throw new Error("Invalid email link.");
  const filter = {
    projectId,
    tokenHash: tokenHash(token),
    phase,
    expiresAt: { $gt: new Date() },
  };
  const pending = await AppAuthRequest.findOne(filter).select("+otpHash");
  if (!pending)
    throw new Error("This email link has expired or was already used.");
  if (pending.otpHash) {
    if (typeof code !== "string" || !/^\d{6,10}$/.test(code))
      throw new Error("Enter the numeric code from your email.");
    const attempts = pending.attempts || 0;
    if (attempts >= 5)
      throw new Error(
        "This code has reached its attempt limit. Request a new email.",
      );
    const reserved = await AppAuthRequest.findOneAndUpdate(
      {
        ...filter,
        $or: [
          { attempts },
          ...(attempts === 0 ? [{ attempts: { $exists: false } }] : []),
        ],
      },
      { $set: { attempts: attempts + 1 } },
      { returnDocument: "after" },
    );
    if (!reserved) throw new Error("The code request changed. Try again.");
    if (!(await checkPassword(`otp:${token}:${code}`, pending.otpHash)))
      throw new Error("The email code is incorrect.");
  }
  const grant =
    await AppAuthRequest.findOneAndDelete(filter).select("+passwordHash");
  if (!grant)
    throw new Error("This email link has expired or was already used.");
  return grant;
}
