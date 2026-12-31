import { SupabaseError } from './policy.js';

/** Consent is carried outside the prompt; prose can never grant import access. */
export function parseDataSetupRequest(value: unknown): { copyExamples: boolean } | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'copyExamples')
    || typeof (value as { copyExamples?: unknown }).copyExamples !== 'boolean') {
    throw new SupabaseError('Choose the example-data option in Data setup and try again.', 'SUPABASE_INVALID_DATA', 400);
  }
  return { copyExamples: (value as { copyExamples: boolean }).copyExamples };
}
