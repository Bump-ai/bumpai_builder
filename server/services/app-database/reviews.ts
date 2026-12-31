import { createHmac, timingSafeEqual } from "node:crypto";
import { AppDatabaseError } from "./config.js";
export function signDatabaseReview(
  projectId: string,
  actor: string,
  purpose: string,
  details: unknown,
) {
  const payload = Buffer.from(
    JSON.stringify({
      projectId,
      actor,
      purpose,
      details,
      expires: Date.now() + 5 * 60_000,
    }),
  ).toString("base64url");
  const mac = createHmac("sha256", process.env.BUMP_DATABASE_ROLE_SECRET!)
    .update(`bump-review-v1:${payload}`)
    .digest("base64url");
  return `${payload}.${mac}`;
}
export function verifyDatabaseReview(
  token: unknown,
  projectId: string,
  actor: string,
  purpose: string,
): any {
  try {
    if (
      typeof token !== "string" ||
      token.length > (purpose === "access-plan" ? 65536 : 8192)
    )
      throw new Error();
    const [payload, signature, extra] = token.split(".");
    if (!payload || !signature || extra) throw new Error();
    const expected = createHmac(
        "sha256",
        process.env.BUMP_DATABASE_ROLE_SECRET!,
      )
        .update(`bump-review-v1:${payload}`)
        .digest(),
      actual = Buffer.from(signature, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw new Error();
    const value = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    if (
      value.projectId !== projectId ||
      value.actor !== actor ||
      value.purpose !== purpose ||
      !Number.isFinite(value.expires) ||
      value.expires < Date.now()
    )
      throw new Error();
    return value.details;
  } catch {
    throw new AppDatabaseError(
      "Review expired or does not match this project/account. Review the action again.",
      "APP_DATABASE_REVIEW_REQUIRED",
      409,
    );
  }
}
