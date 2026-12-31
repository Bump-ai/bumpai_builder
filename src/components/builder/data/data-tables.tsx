"use client";

import * as React from "react";
import { Pencil, Trash2 } from "lucide-react";
import type { SupabaseDataTable } from "@/types/supabase-data";
import { Button } from "@/components/ui/button";
import { TableBody, TableCell, TableHead, TableHeaderCell, TableHeaderRow, TableRow } from "@/components/ui/table";
import { Tag } from "@/components/ui/tag";

const scrollClass = "max-h-[min(60vh,36rem)] max-w-full overflow-auto rounded-md border border-line focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas";

export function displayDataValue(value: unknown): string {
  if (value === null || value === undefined) return "Null";
  if (typeof value === "object") return JSON.stringify(value);
  if (value === "") return '""';
  return String(value);
}

export function DataRowsTable({ table, rows, busy, onEdit, onDelete, deleteButtonsRef }: {
  table: SupabaseDataTable;
  rows: Record<string, unknown>[];
  busy: boolean;
  onEdit: (row: Record<string, unknown>) => void;
  onDelete: (row: Record<string, unknown>) => void;
  deleteButtonsRef: React.RefObject<Map<string, HTMLButtonElement>>;
}) {
  return (
    <div role="region" aria-label={`${table.name} rows`} tabIndex={0} className={scrollClass}>
      <table aria-label={`${table.name} data`} className="w-full table-fixed border-collapse text-sm" style={{ minWidth: Math.max(440, table.columns.length * 170 + 96) }}>
        <colgroup>{table.columns.map((column) => <col key={column.name} />)}<col style={{ width: 96 }} /></colgroup>
        <TableHead className="sticky top-0 z-20 bg-surface-1">
          <TableHeaderRow>
            {table.columns.map((column) => <TableHeaderCell key={column.name} scope="col"><span title={column.name} className="block truncate font-mono text-xs text-fg">{column.name}</span><span className="mt-1 block text-[11px] font-normal">{column.type}</span></TableHeaderCell>)}
            <TableHeaderCell scope="col" className="sticky right-0 z-10 w-24 bg-surface-1 px-3 text-right shadow-[-1px_0_0_var(--color-line)]">Actions</TableHeaderCell>
          </TableHeaderRow>
        </TableHead>
        <TableBody>
          {rows.map((row, index) => {
            const rowId = typeof row.id === "string" ? row.id : null;
            return (
              <TableRow key={rowId ?? index} className="group">
                {table.columns.map((column) => {
                  const value = row[column.name];
                  const text = displayDataValue(value);
                  return <TableCell key={column.name} className="min-w-0 py-3"><div title={text} className={`w-full truncate ${value == null ? "text-fg-subtle italic" : "text-fg-muted"}`}>{text}</div></TableCell>;
                })}
                <TableCell className="sticky right-0 z-10 w-24 bg-canvas px-3 text-right shadow-[-1px_0_0_var(--color-line)] group-hover:bg-surface-2">
                  <div className="flex justify-end gap-1">
                    <Button variant="ghost" size="icon-sm" aria-label={`Edit row ${rowId ?? index + 1}`} disabled={busy || !rowId} onClick={() => onEdit(row)}><Pencil /></Button>
                    <Button ref={(element) => { if (!rowId) return; if (element) deleteButtonsRef.current.set(rowId, element); else deleteButtonsRef.current.delete(rowId); }} variant="ghost" size="icon-sm" aria-label={`Delete row ${rowId ?? index + 1}`} disabled={busy || !rowId} onClick={() => onDelete(row)} className="text-danger-text hover:text-danger-text"><Trash2 /></Button>
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </table>
    </div>
  );
}

export function DataSchemaTable({ table }: { table: SupabaseDataTable }) {
  return (
    <div role="region" aria-label={`${table.name} schema`} tabIndex={0} className={scrollClass}>
      <table aria-label={`${table.name} columns`} className="w-full min-w-[540px] border-collapse text-sm">
        <TableHead className="sticky top-0 z-10 bg-surface-1">
          <TableHeaderRow>
            <TableHeaderCell scope="col">Column</TableHeaderCell>
            <TableHeaderCell scope="col">Type</TableHeaderCell>
            <TableHeaderCell scope="col">Required</TableHeaderCell>
            <TableHeaderCell scope="col">Default</TableHeaderCell>
          </TableHeaderRow>
        </TableHead>
        <TableBody>
          {table.columns.map((column) => (
            <TableRow key={column.name}>
              <TableCell><div className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs">{column.name}</span>{column.primaryKey && <Tag>Primary key</Tag>}{column.generated && !column.primaryKey && <Tag>Generated</Tag>}</div></TableCell>
              <TableCell className="text-fg-muted">{column.type}</TableCell>
              <TableCell className="text-fg-muted">{column.nullable ? "No" : "Yes"}</TableCell>
              <TableCell className="text-fg-muted">{column.generated ? "Generated automatically" : column.hasDefault ? "Database default" : "None"}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </table>
    </div>
  );
}
