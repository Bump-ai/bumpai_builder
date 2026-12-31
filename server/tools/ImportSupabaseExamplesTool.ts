import path from 'node:path';
import { parseSupabaseExampleImport, type SupabaseExampleImportCapability, type SupabaseExampleImportInput, type SupabaseExampleImportResult } from '../services/supabase/SupabaseExampleImport.js';
import { requireSupabaseDataActor } from './GetSupabaseSchemaTool.js';
import { SupabaseError } from '../services/supabase/policy.js';

type Importer = (aiProjectId: string, userId: string, capability: SupabaseExampleImportCapability, input: SupabaseExampleImportInput) => Promise<SupabaseExampleImportResult>;
const importExamples: Importer = async (...args) => (await import('../services/supabase/ProjectSupabaseDataService.js')).importSupabaseExamples(...args);

export class ImportSupabaseExamplesTool {
  name = 'import_supabase_examples';
  description = 'Copy existing public EXAMPLE records from this app’s original frontend source into a verified public_read table, only for this explicitly authorized Data setup request. Never imports private user data, customer records, passwords or tokens. Insert-only, bounded and idempotent; existing/edited rows are never overwritten. Read the original sample data before changing source. No SQL, credentials, ownership fields or authorization parameters accepted.';
  private readonly projectId: string;
  constructor(workingDir: string, private readonly userId: string | undefined, private readonly capability: SupabaseExampleImportCapability | undefined, private readonly importer: Importer = importExamples) {
    this.projectId = path.basename(workingDir).replace(/^project-/, '');
  }
  toGeminiFunction() {
    return { name: this.name, description: this.description, parameters: { type: 'object', required: ['table', 'rows'], properties: {
      table: { type: 'string', description: 'Existing managed logical table name. Must use verified public_read access; private tables always start empty.' },
      rows: { type: 'array', description: 'At most 50 original public examples in this call; 100 rows/64 KB across this request. Keep values from the original source, never invent records.', items: { type: 'object', required: ['sampleId', 'values'], properties: {
        sampleId: { type: 'string', description: 'Stable original source file + sample ID, e.g. src/data/products.ts:product-1. Reuse the exact ID on every retry; never use random IDs or current time.' },
        values: { type: 'object', additionalProperties: true, description: 'Editable columns mapped from the original example record. Never include id, created_at or user_id. The broker sets null ownership and protects existing rows.' },
      } } },
    } } };
  }
  async execute(params: unknown, options?: { abortSignal?: AbortSignal }) {
    options?.abortSignal?.throwIfAborted();
    if (!this.capability) throw new SupabaseError('The creator has not authorized copying examples in this Data setup request.', 'SUPABASE_EXAMPLE_IMPORT_NOT_AUTHORIZED', 403);
    const selected = parseSupabaseExampleImport(params);
    const result = await this.importer(this.projectId, requireSupabaseDataActor(this.userId), this.capability, selected);
    options?.abortSignal?.throwIfAborted();
    return { success: true, table: selected.table, inserted: result.inserted, skipped: result.skipped,
      instructions: 'These public examples are now available through the existing Supabase client. Existing rows were preserved. Replace frontend dummy arrays with real queries, handle query errors, and build/test the app. Private user tables remain empty. Never claim accounts or private records were migrated.' };
  }
}
