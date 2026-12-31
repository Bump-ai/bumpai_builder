"use client";
import type { AccountPolicy } from "../../../../server/services/app-auth/settings";
import { Input } from "@/components/ui/input";
export type { AccountPolicy };
export function AccountPolicyFields({
  value,
  onChange,
  disabled,
}: {
  value: AccountPolicy;
  onChange: (value: AccountPolicy) => void;
  disabled: boolean;
}) {
  return (
    <fieldset
      disabled={disabled}
      className="space-y-4 rounded-lg border border-line p-4"
    >
      <legend className="px-1 text-sm font-medium">
        Email and account security
      </legend>
      <p className="text-xs text-fg-muted">
        These rules apply to new passwords. Email sign-in confirmation follows
        this policy. Address changes and guest upgrades require email proof.
        Password recovery uses a separate one-use email flow.
      </p>
      <label className="flex items-center justify-between gap-4 text-sm">
        Email proof
        <select
          aria-label="Email proof"
          className="rounded border border-line bg-surface-2 p-2"
          value={value.emailDelivery}
          onChange={(event) =>
            onChange({
              ...value,
              emailDelivery: event.target.value as "link" | "code",
            })
          }
        >
          <option value="link">One-use link</option>
          <option value="code">Numeric code and confirmation page</option>
        </select>
      </label>
      {value.emailDelivery === "code" && (
        <label className="flex items-center justify-between gap-4 text-sm">
          Email code digits
          <Input
            className="w-24"
            aria-label="Email code digits"
            type="number"
            min={6}
            max={10}
            value={value.emailOtpDigits}
            onChange={(event) =>
              onChange({ ...value, emailOtpDigits: Number(event.target.value) })
            }
          />
        </label>
      )}
      {(
        [
          ["passwordMinLength", "Minimum password length", 8, 128],
          ["recentLoginMinutes", "Recent login window (minutes)", 1, 60],
          ["emailLinkMinutes", "Email link lifetime (minutes)", 5, 60],
          ["emailSendsPerHour", "Account emails per recipient per hour", 1, 20],
        ] as const
      ).map(([key, label, min, max]) => (
        <label
          key={key}
          className="flex items-center justify-between gap-4 text-sm"
        >
          {label}
          <Input
            className="w-24"
            aria-label={label}
            type="number"
            min={min}
            max={max}
            value={value[key]}
            onChange={(event) =>
              onChange({ ...value, [key]: Number(event.target.value) })
            }
          />
        </label>
      ))}
      {(
        [
          ["requireUppercase", "Require an uppercase letter"],
          ["requireLowercase", "Require a lowercase letter"],
          ["requireNumber", "Require a number"],
          ["requireSymbol", "Require a symbol"],
          [
            "secureEmailChange",
            "Require confirmation from both old and new email addresses",
          ],
          [
            "emailConfirmationRequired",
            "Require email confirmation before password sign-in",
          ],
          [
            "checkBreachedPasswords",
            "Reject breached passwords (Have I Been Pwned hash-prefix check)",
          ],
          [
            "requireCurrentPassword",
            "Require current password when changing a password",
          ],
          [
            "requireRecentLogin",
            "Require recent login when changing a password",
          ],
        ] as const
      ).map(([key, label]) => (
        <label key={key} className="flex items-center gap-3 text-sm">
          <input
            type="checkbox"
            checked={value[key]}
            onChange={(event) =>
              onChange({ ...value, [key]: event.target.checked })
            }
          />
          {label}
        </label>
      ))}
    </fieldset>
  );
}
