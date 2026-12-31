import { SupabaseError } from './policy.js';

export interface SupabaseAuthSettingsPatch {
  emailEnabled?: boolean;
  signupEnabled?: boolean;
  emailConfirmationRequired?: boolean;
}

/** Explicitly limit creator-managed settings; provider secrets are never accepted. */
export function parseAuthSettingsPatch(value: unknown): SupabaseAuthSettingsPatch {
  const allowed = ['emailEnabled', 'signupEnabled', 'emailConfirmationRequired'];
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length ||
      Object.entries(value).some(([key, setting]) => !allowed.includes(key) || typeof setting !== 'boolean')) {
    throw new SupabaseError('Choose valid authentication settings.', 'SUPABASE_INVALID_SETTINGS', 400);
  }
  return { ...value };
}

export function providerAuthSettingsPatch(value: unknown): Record<string, boolean> {
  const settings = parseAuthSettingsPatch(value);
  return {
    ...(settings.emailEnabled !== undefined ? { external_email_enabled: settings.emailEnabled } : {}),
    ...(settings.signupEnabled !== undefined ? { disable_signup: !settings.signupEnabled } : {}),
    ...(settings.emailConfirmationRequired !== undefined ? { mailer_autoconfirm: !settings.emailConfirmationRequired } : {}),
  };
}
