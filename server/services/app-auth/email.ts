import { Resend } from "resend";
import { AppAuthRequest, AppDevMail, AppAuthSettings } from "./store.js";
import { AppEmailBudget } from "../../models/AppAuth.mongoose.js";
import { accountPolicy } from "./settings.js";
import { isLocalMode } from "../../local/config.js";
import { getInviteFromAddress } from "../../utils/appOrigin.js";
import { appCallback, escapeHtml, opaqueToken, tokenHash } from "./policy.js";
import { randomInt } from "node:crypto";
import { hashPassword } from "./accounts.js";
export const localMail = () =>
  isLocalMode() && process.env.NODE_ENV !== "production";
export const emailReady = () =>
  localMail() || Boolean(process.env.RESEND_API_KEY);
export async function reserveEmail(key: string, limit: number) {
  const hour = Math.floor(Date.now() / 3_600_000);
  try {
    const reserved = await AppEmailBudget.findOneAndUpdate(
      { key: `${key}:${hour}`, count: { $lt: limit } },
      {
        $inc: { count: 1 },
        $setOnInsert: { expiresAt: new Date((hour + 2) * 3_600_000) },
      },
      { upsert: true, returnDocument: "after" },
    );
    if (!reserved)
      throw new Error("Email limit reached. Please try again later.");
  } catch (error: any) {
    if (error.code === 11000)
      throw new Error("Email limit reached. Please try again later.");
    throw error;
  }
}
export async function sendAccountEmail(
  project: any,
  user: any,
  kind:
    | "verify"
    | "reset"
    | "invite"
    | "email_change_old"
    | "email_change_new"
    | "verify_current",
  destination: string,
  signup?: {
    passwordHash?: string;
    name?: string;
    recipient?: string;
    changeId?: string;
    newEmail?: string;
    upgradeGuest?: boolean;
  },
) {
  if (!emailReady()) throw new Error("App email delivery is not configured.");
  const url = await appCallback(destination, project, [kind]);
  const policy = accountPolicy(
    await AppAuthSettings.findOne({ projectId: project._id }),
  );
  const recipient = signup?.recipient || user.email;
  await reserveEmail(
    `recipient:${project._id}:${tokenHash(recipient)}`,
    policy.emailSendsPerHour,
  );
  const projectLimit = Number(process.env.APP_AUTH_EMAIL_HOURLY_LIMIT || 200);
  await reserveEmail(
    `project:${project._id}`,
    Number.isInteger(projectLimit) && projectLimit >= 1 && projectLimit <= 10000
      ? projectLimit
      : 200,
  );
  const token = opaqueToken();
  const expiresAt = new Date(Date.now() + policy.emailLinkMinutes * 60_000);
  const code =
    policy.emailDelivery === "code"
      ? String(randomInt(10 ** policy.emailOtpDigits)).padStart(
          policy.emailOtpDigits,
          "0",
        )
      : null;
  const request = await AppAuthRequest.create({
    tokenHash: tokenHash(token),
    phase: kind,
    projectId: project._id,
    userId: user._id,
    credentialRevision: user.credentialRevision || 0,
    expiresAt,
    attempts: 0,
    ...(code ? { otpHash: await hashPassword(`otp:${token}:${code}`) } : {}),
    ...(kind === "verify" && signup
      ? { passwordHash: signup.passwordHash, name: signup.name }
      : {}),
    ...(signup?.changeId ? { changeId: signup.changeId } : {}),
    ...(signup?.upgradeGuest ? { upgradeGuest: true } : {}),
    email: recipient,
  });
  url.searchParams.set("token", token);
  if (code) url.searchParams.set("code_mode", "1");
  const action =
    kind === "reset"
      ? "Reset your password"
      : kind === "invite"
        ? "Accept your invitation"
        : kind === "email_change_old"
          ? "Confirm the change from your current email"
          : kind === "email_change_new"
            ? "Confirm your new email"
            : "Verify your email";
  const subject = `${action} — ${project.name}`;
  const change = signup?.newEmail
    ? `Requested new email: ${signup.newEmail}\n\n`
    : "";
  const text = `${action} for ${project.name}\n\n${url}\n\n${change}${code ? `Your code: ${code}\nOpen the link and enter this code.\n\n` : ""}This link expires in ${policy.emailLinkMinutes} minutes and can only be used once. If you did not request this email, you can ignore it.`;
  try {
    if (localMail()) {
      await AppDevMail.create({
        projectId: project._id,
        recipient,
        subject,
        text,
        expiresAt: new Date(Date.now() + 86400000),
      });
      user.confirmationSentAt = new Date();
      if (kind === "invite") user.invitedAt = new Date();
      await user.save();
      return;
    }
    const result = await new Resend(process.env.RESEND_API_KEY!).emails.send(
      {
        from: process.env.APP_AUTH_FROM_EMAIL || getInviteFromAddress(),
        to: recipient,
        subject,
        text,
        html: `<html lang="en"><body style="font:16px system-ui;line-height:1.6"><h1>${escapeHtml(action)}</h1><p>For ${escapeHtml(project.name)}</p><p><a href="${escapeHtml(url.toString())}">${escapeHtml(action)}</a></p>${change ? `<p>${escapeHtml(change)}</p>` : ""}${code ? `<p>Your code: <strong>${code}</strong>. Open the link and enter this code.</p>` : ""}<p>This link expires in ${policy.emailLinkMinutes} minutes and can only be used once. If you did not request this email, you can ignore it.</p></body></html>`,
      },
      { idempotencyKey: `app-auth/${request._id}` },
    );
    if (result.error)
      throw new Error("The account email could not be sent. Please try again.");
    user.confirmationSentAt = new Date();
    if (kind === "invite") user.invitedAt = new Date();
    await user.save();
  } catch (error) {
    await AppAuthRequest.deleteOne({ _id: request._id });
    throw error;
  }
}
