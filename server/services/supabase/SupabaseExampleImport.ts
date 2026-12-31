import { createHash } from 'node:crypto';
import { SupabaseError } from './policy.js';

export const SUPABASE_EXAMPLE_ROWS_PER_CALL = 50;
export const SUPABASE_EXAMPLE_ROWS_PER_REQUEST = 100;
export const SUPABASE_EXAMPLE_BYTES_PER_REQUEST = 65_536;
export interface SupabaseExampleRow { sampleId: string; values: Record<string, unknown> }
export interface SupabaseExampleImportInput { table: string; rows: SupabaseExampleRow[] }
export interface SupabaseExampleImportResult { inserted: number; skipped: number }
/** Server-owned request capability. Never expose it as a model parameter or tool result. */
export interface SupabaseExampleImportCapability { grantId: string; requestId: string }
export interface SupabaseDataSetupRequest { copyExamples: boolean }

const invalid = () => new SupabaseError('Import up to 50 original public examples with stable sampleId values and editable column values only. Do not include IDs, creation dates or ownership.', 'SUPABASE_INVALID_EXAMPLES', 400);
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value)));
function plainJson(value: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(item => plainJson(item, depth + 1));
  return record(value) && Object.entries(value).every(([key, item]) => !['__proto__', 'constructor', 'prototype'].includes(key) && plainJson(item, depth + 1));
}

export function parseSupabaseExampleImport(input: unknown): SupabaseExampleImportInput {
  if (!record(input) || Object.keys(input).length !== 2 || !Object.hasOwn(input, 'table') || !Object.hasOwn(input, 'rows') ||
      typeof input.table !== 'string' || !/^[a-z][a-z0-9_]{0,31}$/.test(input.table) || input.table.startsWith('bump_') || input.table.startsWith('pg_') ||
      !Array.isArray(input.rows) || !input.rows.length || input.rows.length > SUPABASE_EXAMPLE_ROWS_PER_CALL) throw invalid();
  const seen = new Set<string>();
  const rows = input.rows.map(row => {
    if (!record(row) || Object.keys(row).length !== 2 || !Object.hasOwn(row, 'sampleId') || !Object.hasOwn(row, 'values') ||
        typeof row.sampleId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,159}$/.test(row.sampleId) || seen.has(row.sampleId) ||
        !record(row.values) || !Object.keys(row.values).length || Object.keys(row.values).some(key => ['id', 'created_at', 'user_id'].includes(key)) || !plainJson(row.values)) throw invalid();
    seen.add(row.sampleId);
    return { sampleId: row.sampleId, values: row.values };
  });
  if (Buffer.byteLength(JSON.stringify({ table: input.table, rows })) > SUPABASE_EXAMPLE_BYTES_PER_REQUEST) throw invalid();
  return { table: input.table, rows };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (record(value)) return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}
export function supabaseExampleImportDigest(input: SupabaseExampleImportInput): string {
  // Reordering records/column keys is the same retry; array values retain order.
  const ordered = { table: input.table, rows: [...input.rows].sort((a, b) => a.sampleId.localeCompare(b.sampleId)) };
  return createHash('sha256').update(JSON.stringify(canonical(ordered))).digest('hex');
}
export function supabaseExampleRowId(projectId: string, table: string, sampleId: string): string {
  const bytes = createHash('sha256').update(JSON.stringify(['bump-public-example-v1', projectId, table, sampleId])).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80; // RFC 9562 custom deterministic UUID (version 8).
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
