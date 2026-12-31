import { AppDatabaseError } from "../app-database/config.js";

export const defaultAccountPolicy = {
  passwordMinLength: 12,
  requireUppercase: false,
  requireLowercase: false,
  requireNumber: false,
  requireSymbol: false,
  checkBreachedPasswords: false,
  requireCurrentPassword: true,
  requireRecentLogin: true,
  recentLoginMinutes: 10,
  emailLinkMinutes: 30,
  emailSendsPerHour: 5,
  emailDelivery: "link" as "link" | "code",
  emailOtpDigits: 6,
  secureEmailChange: true,
  emailConfirmationRequired: true,
};
export type AccountPolicy = typeof defaultAccountPolicy;
export function accountPolicy(settings?: any): AccountPolicy {
  return { ...defaultAccountPolicy, ...(settings?.accountPolicy || {}) };
}
export function validateAccountPolicy(input: unknown): AccountPolicy {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new AppDatabaseError("Provide account policy settings.");
  const policy = { ...defaultAccountPolicy, ...input };
  for (const key of Object.keys(input))
    if (!Object.hasOwn(defaultAccountPolicy, key))
      throw new AppDatabaseError(`Unsupported account setting: ${key}.`);
  for (const key of [
    "requireUppercase",
    "requireLowercase",
    "requireNumber",
    "requireSymbol",
    "checkBreachedPasswords",
    "requireCurrentPassword",
    "requireRecentLogin",
    "secureEmailChange",
    "emailConfirmationRequired",
  ] as const)
    if (typeof policy[key] !== "boolean")
      throw new AppDatabaseError(`${key} must be a boolean.`);
  for (const [key, min, max] of [
    ["passwordMinLength", 8, 128],
    ["recentLoginMinutes", 1, 60],
    ["emailLinkMinutes", 5, 60],
    ["emailSendsPerHour", 1, 20],
    ["emailOtpDigits", 6, 10],
  ] as const)
    if (
      !Number.isInteger(policy[key]) ||
      policy[key] < min ||
      policy[key] > max
    )
      throw new AppDatabaseError(`${key} must be between ${min} and ${max}.`);
  if (!["link", "code"].includes(policy.emailDelivery))
    throw new AppDatabaseError("Choose link or code email delivery.");
  return policy;
}
export function validatePassword(
  value: unknown,
  policy = defaultAccountPolicy,
): string {
  if (
    typeof value !== "string" ||
    value.length < policy.passwordMinLength ||
    value.length > 128
  )
    throw new Error(
      `Use a password between ${policy.passwordMinLength} and 128 characters.`,
    );
  for (const [key, pattern, label] of [
    ["requireUppercase", /[A-Z]/, "an uppercase letter"],
    ["requireLowercase", /[a-z]/, "a lowercase letter"],
    ["requireNumber", /[0-9]/, "a number"],
    ["requireSymbol", /[^A-Za-z0-9\s]/, "a symbol"],
  ] as const)
    if (policy[key] && !pattern.test(value))
      throw new Error(`The password must contain ${label}.`);
  return value;
}
