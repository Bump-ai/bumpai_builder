import type { DataSetupConfig } from './data-setup-state';

export function dataSetupPrompt(config: DataSetupConfig): string {
  const access = config.accessMode === 'private'
    ? 'Use private per-user tables for these features. Require real app sign-in before reading or writing; each user may access only their own records.'
    : config.accessMode === 'public_read'
      ? 'Use public-read tables for public content. Anyone may read it; signed-in users may change only records they own. Creator-managed examples have no app-user owner.'
      : config.accessMode === 'mixed'
        ? 'Choose private per-user tables for personal records and public-read tables only for intentionally public content. Explain which features use each access rule.'
        : 'Automatically infer access rules from the app and its original brief. Keep personal records private per user, and use public-read tables only for content that is clearly intended to be public. When intent is unclear, default to private. Explain the inferred access rules. Never broaden existing private tables or records to public access.';
  return [
    'Set up a real Supabase backend for this app. Infer what it needs from the original app brief, conversation context and existing source, including its pages, forms, displayed data and user actions. The creator does not need to describe the backend or supply technical requirements.',
    config.description.trim()
      ? `Optional additional instructions from the creator: ${config.description.trim()}`
      : 'No additional instructions were supplied. Work out what the app should save from the original brief and existing app; do not ask the creator to repeat them.',
    access,
    config.copyExamples && config.accessMode !== 'private'
      ? 'The creator explicitly opted to copy existing PUBLIC hard-coded example records. Inspect the existing source for those examples and use import_supabase_examples after setting up matching public-read tables. Use stable sampleId values from original example IDs or semantic identifiers so retries do not duplicate records. Never import private/personal records, sample accounts, passwords, or invented customers. If the import tool is unavailable, report that and do not simulate an import.'
      : 'Start newly created tables empty. Do not import dummy records or example accounts. Preserve all records already in the database.',
    'Use get_context to read the stored project brief and current source, combine them with available conversation history, and read relevant files from the returned file tree. Use get_supabase_schema to inspect the current database before editing. Infer the tables, fields, relationships, sign-in flows and access rules needed for the app features. Use setup_supabase_data to prepare supported real tables, row-level security (RLS) and the shared typed Supabase client. Preserve existing table access rules; never make existing private data public. Add or reuse real app authentication where required. Connect the relevant pages, forms and actions to real database reads and writes, replacing dummy arrays, localStorage persistence, mock responses and placeholder submit handlers; do not silently fall back to sample data. Preserve the visual design, routes, and unrelated features. Include loading, empty, saved and failure states. Do not claim successful saves without checking the database response.',
    'Build and verify the updated app with its current Supabase connection and schema. Report which frontend features were converted, which public examples were copied, and any unsupported behavior that still needs work. Do not claim private records or app users were migrated. The creator will test saving and refreshing in Preview before publishing.',
  ].join('\n\n');
}
