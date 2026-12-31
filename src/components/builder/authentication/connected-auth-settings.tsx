"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { SupabaseProjectState } from "@/types/supabase";

export type AuthSettingValues = Pick<NonNullable<SupabaseProjectState["auth"]>, "emailEnabled" | "signupEnabled" | "emailConfirmationRequired">;
export function authSettingValues(auth: SupabaseProjectState["auth"]): AuthSettingValues {
  return {
    emailEnabled: auth?.emailEnabled ?? false,
    signupEnabled: auth?.signupEnabled ?? false,
    emailConfirmationRequired: auth?.emailConfirmationRequired ?? false,
  };
}
export const AUTH_SETTING_FIELDS: Array<{ key: keyof AuthSettingValues; label: string; description: string }> = [
  { key: "emailEnabled", label: "Email and password sign-in", description: "Allow email sign-in. Turning this off blocks new email sign-ins; existing sessions and user data remain." },
  { key: "signupEnabled", label: "Allow new accounts", description: "Let new people sign up. Existing members can still sign in when this is off." },
  { key: "emailConfirmationRequired", label: "Require email confirmation", description: "Ask new members to confirm their email before signing in." },
];

export function AuthSettings({ state, draft, onDraftChange, disabled, saving, onSave }: {
  state: SupabaseProjectState;
  draft: AuthSettingValues;
  onDraftChange: (key: keyof AuthSettingValues, checked: boolean) => void;
  disabled: boolean;
  saving: boolean;
  onSave: (changes: Partial<AuthSettingValues>) => Promise<boolean>;
}) {
  const id = React.useId();
  const [saved, setSaved] = React.useState(false);
  const changes = Object.fromEntries(AUTH_SETTING_FIELDS
    .filter(({ key }) => state.auth && draft[key] !== state.auth[key])
    .map(({ key }) => [key, draft[key]])) as Partial<AuthSettingValues>;
  const hasChanges = Object.keys(changes).length > 0;
  const canEdit = state.canConfigureAuth === true;

  if (!state.auth) return <p className="text-sm text-fg-muted">Authentication settings could not be loaded. Refresh status to try again.</p>;

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h3 className="text-sm font-semibold text-fg">Sign-in settings</h3>
        <p className="mt-1 text-xs leading-relaxed text-fg-muted">Changes apply to all apps sharing the same authentication service.</p>
      </div>
      <div className="divide-y divide-line rounded-md border border-line px-3">
        {AUTH_SETTING_FIELDS.map(({ key, label, description }) => (
          <div key={key} className="flex items-start justify-between gap-4 py-3">
            <div className="min-w-0">
              <Label htmlFor={`${id}-${key}`}>{label}</Label>
              <p id={`${id}-${key}-description`} className="mt-1 text-xs leading-relaxed text-fg-muted">{description}</p>
            </div>
            <Switch
              id={`${id}-${key}`}
              aria-describedby={`${id}-${key}-description`}
              checked={draft[key]}
              disabled={disabled || !canEdit}
              onCheckedChange={(checked) => { onDraftChange(key, checked); setSaved(false); }}
              className="mt-0.5"
            />
          </div>
        ))}
      </div>
      {state.authSettingsNote && <p className="text-xs leading-relaxed text-fg-muted">{state.authSettingsNote}</p>}
      {!canEdit && !state.authSettingsNote && <p className="text-xs leading-relaxed text-fg-muted">A project owner or workspace admin can change authentication settings.</p>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span role="status" className="text-xs text-fg-muted">{saving ? "Saving authentication settings…" : saved && !hasChanges ? "Settings saved" : ""}</span>
        <Button disabled={disabled || !canEdit || !hasChanges} loading={saving} onClick={async () => { if (await onSave(changes)) setSaved(true); }}>Save settings</Button>
      </div>
    </div>
  );
}
