import type {
  SupabaseDataColumnInput,
  SupabaseDataInstallationStatus,
  SupabaseDataMutationResponse,
  SupabaseDataRowsResponse,
  SupabaseDataSchema,
  SupabaseDataTable,
  SupabaseDataTableInput,
} from "@/types/supabase-data";
import { apiClient } from "./client";

const base = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/supabase/data`;
const tablePath = (projectId: string, table: string) => `${base(projectId)}/tables/${encodeURIComponent(table)}`;

export function getSupabaseDataStatus(projectId: string): Promise<SupabaseDataInstallationStatus> {
  return apiClient.get(`${base(projectId)}/status`);
}

export function getSupabaseDataSchema(projectId: string): Promise<SupabaseDataSchema> {
  return apiClient.get(`${base(projectId)}/schema`);
}

export function createSupabaseDataTable(projectId: string, input: SupabaseDataTableInput): Promise<SupabaseDataTable> {
  return apiClient.post(`${base(projectId)}/tables`, input);
}

export function addSupabaseDataColumns(projectId: string, table: string, columns: SupabaseDataColumnInput[]): Promise<SupabaseDataTable> {
  return apiClient.post(`${tablePath(projectId, table)}/columns`, { columns });
}

export function listSupabaseDataRows(projectId: string, table: string, page = 1): Promise<SupabaseDataRowsResponse> {
  return apiClient.get(`${tablePath(projectId, table)}/rows?page=${page}`);
}

export function insertSupabaseDataRow(projectId: string, table: string, values: Record<string, unknown>): Promise<SupabaseDataMutationResponse> {
  return apiClient.post(`${tablePath(projectId, table)}/rows`, { values });
}

export function updateSupabaseDataRow(projectId: string, table: string, rowId: string, values: Record<string, unknown>): Promise<SupabaseDataMutationResponse> {
  return apiClient.patch(`${tablePath(projectId, table)}/rows/${encodeURIComponent(rowId)}`, { values });
}

export function deleteSupabaseDataRow(projectId: string, table: string, rowId: string): Promise<{ deleted: true }> {
  return apiClient.delete(`${tablePath(projectId, table)}/rows/${encodeURIComponent(rowId)}`);
}
