"use client";

import * as React from "react";
import { Globe2, LockKeyhole, Plus, Trash2 } from "lucide-react";
import type { SupabaseDataAccessMode, SupabaseDataColumn, SupabaseDataColumnInput, SupabaseDataColumnType, SupabaseDataTable, SupabaseDataTableInput } from "@/types/supabase-data";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

const COLUMN_TYPES: Array<{ value: SupabaseDataColumnType; label: string }> = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "boolean", label: "Boolean" },
  { value: "uuid", label: "UUID" },
  { value: "timestamp", label: "Timestamp" },
  { value: "json", label: "JSON" },
];
const NAME_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
const SYSTEM_COLUMNS = new Set(["id", "created_at", "user_id"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const selectClass = "h-9 w-full min-w-0 rounded-md border border-line-strong bg-field px-3 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-not-allowed disabled:bg-surface-1 disabled:text-fg-subtle";

export function DataSelect({ className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(selectClass, className)} {...props} />;
}

interface ColumnDraft extends SupabaseDataColumnInput { key: number }

export function DataTableForm({ table, busy, disabled = false, onCancel, onSubmit }: {
  table?: SupabaseDataTable;
  busy: boolean;
  disabled?: boolean;
  onCancel: () => void;
  onSubmit: (input: SupabaseDataTableInput) => Promise<void>;
}) {
  const id = React.useId();
  const sequence = React.useRef(1);
  const [name, setName] = React.useState("");
  const [accessMode, setAccessMode] = React.useState<SupabaseDataAccessMode>("private");
  const [columns, setColumns] = React.useState<ColumnDraft[]>([{ key: 0, name: "", type: "text", nullable: true }]);
  const [error, setError] = React.useState<string | null>(null);
  const locked = busy || disabled;
  const existingNames = new Set(table?.columns.map((column) => column.name) ?? []);
  const columnLimit = 32 - (table?.columns.filter((column) => !SYSTEM_COLUMNS.has(column.name)).length ?? 0);

  const updateColumn = (key: number, patch: Partial<SupabaseDataColumnInput>) => {
    setColumns((current) => current.map((column) => column.key === key ? { ...column, ...patch } : column));
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (locked) return;
    setError(null);
    if (!table && !NAME_PATTERN.test(name)) {
      setError("Use a table name starting with a lowercase letter, followed by lowercase letters, numbers or underscores (up to 32 characters).");
      return;
    }
    const seen = new Set([...SYSTEM_COLUMNS, ...existingNames]);
    for (const column of columns) {
      if (!NAME_PATTERN.test(column.name)) {
        setError("Column names must start with a lowercase letter and contain only lowercase letters, numbers or underscores (up to 32 characters).");
        return;
      }
      if (seen.has(column.name)) {
        setError(`The column name “${column.name}” is already in use. Choose a different name.`);
        return;
      }
      seen.add(column.name);
    }
    if (columns.length === 0 || columns.length > columnLimit) {
      setError("Add at least one column. A table can have up to 32 custom columns.");
      return;
    }
    await onSubmit({
      name: table?.name ?? name,
      accessMode: table?.accessMode ?? accessMode,
      columns: columns.map(({ name: columnName, type, nullable }) => ({ name: columnName, type, nullable: table ? true : nullable })),
    });
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="flex min-w-0 max-w-3xl flex-col gap-6">
      {error && <p role="alert" className="text-sm leading-relaxed text-danger-text">{error}</p>}
      {!table && <>
        <div className="space-y-2">
          <Label htmlFor={`${id}-name`}>Table name</Label>
          <Input id={`${id}-name`} name="tableName" value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. tasks" maxLength={32} required disabled={locked} autoComplete="off" spellCheck={false} />
          <p className="text-xs text-fg-subtle">Use lowercase letters, numbers and underscores.</p>
        </div>
        <fieldset disabled={locked} className="min-w-0 space-y-2">
          <legend className="mb-2 text-sm font-medium text-fg">App access</legend>
          <div className="grid gap-3 @[38rem]/data:grid-cols-2">
            {([
              { value: "private", label: "Private per user", description: "Signed-in users can read and change only their own rows.", icon: LockKeyhole },
              { value: "public_read", label: "Public read", description: "Anyone can read. Signed-in users can add and change their own rows.", icon: Globe2 },
            ] as const).map(({ value, label, description, icon: Icon }) => (
              <label key={value} className={cn("flex min-w-0 cursor-pointer items-start gap-3 rounded-md border p-4", accessMode === value ? "border-brand bg-surface-2" : "border-line bg-surface-1", locked && "cursor-not-allowed opacity-60")}>
                <input type="radio" name={`${id}-access`} value={value} checked={accessMode === value} onChange={() => setAccessMode(value)} className="mt-1 accent-brand" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-sm font-medium text-fg"><Icon className="size-4 shrink-0" />{label}</span>
                  <span className="mt-1 block text-xs leading-relaxed text-fg-muted">{description}</span>
                </span>
              </label>
            ))}
          </div>
          <p className="text-xs leading-relaxed text-fg-muted">Project owners and workspace admins can manage all rows here. Public tables can also contain rows managed only by these admins.</p>
        </fieldset>
      </>}

      <div className="space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-fg">{table ? `New columns for ${table.name}` : "Columns"}</h3>
          <p className="mt-1 text-xs leading-relaxed text-fg-muted">{table ? "New columns allow empty values so existing rows remain valid." : "An ID, creation time and user_id for the owning app account are included automatically."}</p>
        </div>
        {columns.map((column, index) => (
          <div key={column.key} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-3 rounded-md border border-line bg-surface-1 p-3 @[38rem]/data:grid-cols-[minmax(0,1fr)_9rem_auto_auto]">
            <div className="min-w-0 space-y-2">
              <Label htmlFor={`${id}-column-${column.key}`}>Column {index + 1}</Label>
              <Input id={`${id}-column-${column.key}`} value={column.name} onChange={(event) => updateColumn(column.key, { name: event.target.value })} placeholder="e.g. title" maxLength={32} required disabled={locked} autoComplete="off" spellCheck={false} />
            </div>
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove column ${index + 1}`} disabled={locked || columns.length === 1} onClick={() => setColumns((current) => current.filter((item) => item.key !== column.key))} className="@[38rem]/data:order-4"><Trash2 /></Button>
            <div className="min-w-0 space-y-2">
              <Label htmlFor={`${id}-type-${column.key}`}>Type</Label>
              <DataSelect id={`${id}-type-${column.key}`} value={column.type} disabled={locked} onChange={(event) => updateColumn(column.key, { type: event.target.value as SupabaseDataColumnType })}>
                {COLUMN_TYPES.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
              </DataSelect>
            </div>
            <div className="flex h-9 items-center gap-2">
              {table ? <span className="text-xs text-fg-muted">Optional</span> : <>
                <Checkbox id={`${id}-required-${column.key}`} checked={!column.nullable} onCheckedChange={(required) => updateColumn(column.key, { nullable: required !== true })} disabled={locked} />
                <Label htmlFor={`${id}-required-${column.key}`} className="text-xs">Required</Label>
              </>}
            </div>
          </div>
        ))}
        <Button type="button" variant="secondary" size="sm" disabled={locked || columns.length >= columnLimit} onClick={() => setColumns((current) => [...current, { key: sequence.current++, name: "", type: "text", nullable: true }])}><Plus /> Add another column</Button>
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={busy} disabled={locked || columnLimit <= 0}>{table ? "Add columns" : "Create table"}</Button>
      </div>
    </form>
  );
}

type ValueMode = "keep" | "default" | "value" | "null";
interface ValueDraft { mode: ValueMode; value: string }

function valueText(value: unknown, type: SupabaseDataColumnType): string {
  if (value === null || value === undefined) return "";
  return type === "json" ? JSON.stringify(value, null, 2) : String(value);
}

function initialDraft(column: SupabaseDataColumn, row?: Record<string, unknown>, privateTable = false): ValueDraft {
  if (row) return { mode: "keep", value: valueText(row[column.name], column.type) };
  if (column.name === "user_id") return { mode: privateTable ? "value" : "null", value: "" };
  return { mode: column.hasDefault || column.nullable ? "default" : "value", value: column.type === "boolean" ? "false" : "" };
}

function parseValue(column: SupabaseDataColumn, value: string): unknown {
  if (column.type === "text") return value;
  if (column.type === "boolean") return value === "true";
  if (column.type === "number") {
    const number = Number(value);
    if (!value.trim() || !Number.isFinite(number) || Math.abs(number) > Number.MAX_SAFE_INTEGER) throw new Error(`${column.name} needs a finite number within the supported range.`);
    return number;
  }
  if (column.type === "uuid") {
    if (!UUID_PATTERN.test(value.trim())) throw new Error(`${column.name} needs a valid UUID.`);
    return value.trim();
  }
  if (column.type === "timestamp") {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value.trim()) || !Number.isFinite(new Date(value).getTime())) throw new Error(`${column.name} needs an ISO timestamp, such as 2026-09-17T12:00:00Z.`);
    return new Date(value).toISOString();
  }
  try { return JSON.parse(value); } catch { throw new Error(`${column.name} needs valid JSON.`); }
}

export function DataRowForm({ table, row, busy, disabled = false, onCancel, onSubmit }: {
  table: SupabaseDataTable;
  row?: Record<string, unknown>;
  busy: boolean;
  disabled?: boolean;
  onCancel: () => void;
  onSubmit: (values: Record<string, unknown>) => Promise<void>;
}) {
  const id = React.useId();
  const columns = table.columns.filter((column) => !column.generated && !column.primaryKey);
  const [draft, setDraft] = React.useState<Record<string, ValueDraft>>(() => Object.fromEntries(columns.map((column) => [column.name, initialDraft(column, row, table.accessMode === "private")])));
  const [error, setError] = React.useState<string | null>(null);
  const locked = busy || disabled;
  const update = (column: SupabaseDataColumn, patch: Partial<ValueDraft>) => setDraft((current) => ({ ...current, [column.name]: { ...(current[column.name] ?? initialDraft(column, row, table.accessMode === "private")), ...patch } }));

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (locked) return;
    setError(null);
    const values: Record<string, unknown> = {};
    try {
      for (const column of columns) {
        if (row && column.name === "user_id") continue;
        const field = draft[column.name] ?? initialDraft(column, row, table.accessMode === "private");
        if (field.mode === "keep" || field.mode === "default") continue;
        values[column.name] = field.mode === "null" ? null : parseValue(column, field.value);
      }
      if (row && !Object.keys(values).length) throw new Error("Choose Set value or Null for at least one field to save a change.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Check the field values and try again.");
      return;
    }
    await onSubmit(values);
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="flex min-w-0 max-w-3xl flex-col gap-5">
      <p className="text-sm leading-relaxed text-fg-muted">{row ? "Only fields you choose to change will be saved." : "The ID and creation time are generated automatically. Leave optional fields unset to use their database defaults."}</p>
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      {columns.map((column) => {
        const field = draft[column.name] ?? initialDraft(column, row, table.accessMode === "private");
        const fieldId = `${id}-${column.name}`;
        const owner = column.name === "user_id";
        const immutableOwner = Boolean(row) && owner;
        const canDefault = !row && (column.hasDefault || column.nullable) && !(owner && table.accessMode === "private");
        return (
          <div key={column.name} className="min-w-0 space-y-2 rounded-md border border-line bg-surface-1 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor={fieldId}>{owner ? "Owner account (user_id)" : column.name}{" "}<span className="ml-2 text-xs font-normal text-fg-subtle">{column.type}{!column.nullable ? " · required" : ""}</span></Label>
              <DataSelect aria-label={`Value mode for ${column.name}`} value={field.mode} onChange={(event) => update(column, { mode: event.target.value as ValueMode })} disabled={locked || immutableOwner} className="h-8 w-auto max-w-full text-xs">
                {row && <option value="keep">Keep current value</option>}
                {canDefault && <option value="default">{column.hasDefault ? "Use default" : "Leave unset"}</option>}
                {!immutableOwner && <option value="value">Set value</option>}
                {column.nullable && !immutableOwner && <option value="null">Null</option>}
              </DataSelect>
            </div>
            {field.mode === "value" ? (
              column.type === "boolean" ? <DataSelect id={fieldId} value={field.value || "false"} onChange={(event) => update(column, { value: event.target.value })} disabled={locked}><option value="false">False</option><option value="true">True</option></DataSelect>
                : column.type === "json" || column.type === "text" ? <Textarea id={fieldId} value={field.value} onChange={(event) => update(column, { value: event.target.value })} disabled={locked} rows={column.type === "json" ? 5 : 2} spellCheck={column.type !== "json"} className={column.type === "json" ? "font-mono text-xs" : undefined} aria-describedby={owner ? `${fieldId}-help` : undefined} />
                  : <Input id={fieldId} type={column.type === "number" ? "number" : "text"} step={column.type === "number" ? "any" : undefined} value={field.value} onChange={(event) => update(column, { value: event.target.value })} placeholder={column.type === "timestamp" ? "2026-09-17T12:00:00Z" : owner ? "App user UUID" : undefined} disabled={locked} required autoComplete="off" spellCheck={false} aria-describedby={owner ? `${fieldId}-help` : undefined} />
            ) : <div id={fieldId} className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-md bg-surface-2 px-3 py-2 text-xs text-fg-muted">{field.mode === "keep" ? row?.[column.name] == null ? "Null" : valueText(row[column.name], column.type) || '"" (empty text)' : field.mode === "null" ? "Null — no value" : column.hasDefault ? "The database default will be used." : "This field will be left unset."}</div>}
            {owner && <p id={`${fieldId}-help`} className="text-xs leading-relaxed text-fg-muted">{immutableOwner ? "The owning account is fixed when the row is created and cannot be changed." : table.accessMode === "private" ? "Enter the UUID of an app user. Only that user can access this row in your app." : "Assign an app user's UUID so they can change this row, or choose Null for an admin-managed row. Anyone can read it."}</p>}
          </div>
        );
      })}
      <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={busy} disabled={locked}>{row ? "Save changes" : "Add row"}</Button>
      </div>
    </form>
  );
}
