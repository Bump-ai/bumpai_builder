"use client";
import * as React from "react";
import { apiClient, ApiError } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { BackendOperations } from "./backend-operations";
import type {
  AppDatabaseTable,
  AppDatabaseQueryResult,
} from "@/types/app-database";
type Filter = { column: string; operator: string; value?: unknown };
type Result = AppDatabaseQueryResult & {
  total: number;
  page: number;
  perPage: number;
  versions?: Record<string, string>;
};
const show = (value: unknown) =>
  value == null
    ? ""
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);
const csvCell = (value: unknown) => {
  let text = show(value);
  if (typeof value !== "number" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};
function download(contents: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function RecordGrid({
  base,
  table,
  canManage,
  ready,
}: {
  base: string;
  table: AppDatabaseTable;
  canManage: boolean;
  ready: boolean;
}) {
  const [rows, setRows] = React.useState<Result | null>(null),
    [page, setPage] = React.useState(1),
    [perPage, setPerPage] = React.useState(50),
    [orderBy, setOrderBy] = React.useState("created_at"),
    [descending, setDescending] = React.useState(true),
    [filters, setFilters] = React.useState<Filter[]>([]),
    [visible, setVisible] = React.useState(
      table.columns.map((column) => column.name),
    );
  const [column, setColumn] = React.useState(table.columns[0]?.name || ""),
    [operator, setOperator] = React.useState("eq"),
    [filterValue, setFilterValue] = React.useState("");
  const [selected, setSelected] = React.useState<string[]>([]),
    [draft, setDraft] = React.useState<Record<string, string>>({}),
    [nullFields, setNullFields] = React.useState<string[]>([]),
    [editing, setEditing] = React.useState<Record<string, unknown> | null>(
      null,
    ),
    [editingVersion, setEditingVersion] = React.useState<string | undefined>(),
    [form, setForm] = React.useState(false),
    [deleteIds, setDeleteIds] = React.useState<string[]>([]);
  const [error, setError] = React.useState(""),
    [loadError, setLoadError] = React.useState(""),
    [notice, setNotice] = React.useState(""),
    [busy, setBusy] = React.useState(false),
    [loading, setLoading] = React.useState(false),
    [revision, setRevision] = React.useState(0);
  const mounted = React.useRef(true),
    operation = React.useRef<{ hash: string; id: string } | null>(null),
    pending = React.useRef(false);
  const query = React.useMemo(
    () => ({ page, perPage, orderBy, descending, filters }),
    [page, perPage, orderBy, descending, filters],
  );
  const canWrite = canManage && !table.viewOf;
  const [cell, setCell] = React.useState<{
    row: Record<string, unknown>;
    name: string;
    text: string;
    isNull: boolean;
    version?: string;
  } | null>(null);
  async function saveCell() {
    if (!cell || !canWrite || !ready)
      throw new Error("Choose a writable field.");
    const field = table.columns.find((field) => field.name === cell.name)!;
    let value: unknown = cell.text;
    if (cell.isNull) {
      if (!field.nullable) throw new Error("This field cannot be NULL.");
      value = null;
    } else if (field.type === "jsonb") value = JSON.parse(cell.text);
    else if (field.type === "boolean") {
      if (!["true", "false"].includes(cell.text))
        throw new Error("Use true or false.");
      value = cell.text === "true";
    } else if (/integer|double precision/.test(field.type)) {
      if (!cell.text.trim() || !Number.isFinite(Number(cell.text)))
        throw new Error("Enter a finite number.");
      value = Number(cell.text);
    } else if (field.type !== "text" && !cell.text.trim())
      throw new Error("Enter a value or choose NULL.");
    const input = {
      values: { [cell.name]: value },
      expected: { [cell.name]: cell.row[cell.name] },
      expectedVersion: cell.version,
    };
    await apiClient.patch(
      `${base}/tables/${table.name}/rows/${cell.row.id}`,
      input,
      { headers: { "Idempotency-Key": key({ ...input, rowId: cell.row.id }) } },
    );
    operation.current = null;
    if (mounted.current) {
      setCell(null);
      setNotice("Field saved.");
    }
  }
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  React.useEffect(() => {
    if (!canManage || !ready) {
      setRows(null);
      setCell(null);
      setSelected([]);
      setForm(false);
      setEditing(null);
      setEditingVersion(undefined);
      setDraft({});
      setNullFields([]);
      setDeleteIds([]);
      setError("");
      setLoadError("");
      setNotice("");
      return;
    }
    let live = true;
    setLoading(true);
    setLoadError("");
    void apiClient
      .get<Result>(
        `${base}/tables/${table.name}/rows?query=${encodeURIComponent(JSON.stringify(query))}`,
      )
      .then((value) => {
        if (!live) return;
        if (
          !value.rows.length &&
          value.total > 0 &&
          page > Math.ceil(value.total / perPage)
        ) {
          setPage(Math.ceil(value.total / perPage));
          return;
        }
        setRows(value);
        setSelected([]);
      })
      .catch((reason) => {
        if (live) {
          setRows(null);
          setLoadError(reason.message);
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [base, table.name, query, revision, ready, canManage, page, perPage]);
  async function run(action: () => Promise<void>) {
    if (pending.current || !canManage) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      if (mounted.current) setRevision((value) => value + 1);
    } catch (reason) {
      if (mounted.current) {
        if (reason instanceof ApiError && [401, 403].includes(reason.status)) {
          setCell(null);
          setRows(null);
          setSelected([]);
          setDraft({});
          setEditing(null);
          setEditingVersion(undefined);
          setForm(false);
          setDeleteIds([]);
        }
        setError(
          reason instanceof Error
            ? reason.message
            : "The record operation failed.",
        );
      }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  function key(input: unknown) {
    const hash = JSON.stringify(input);
    if (operation.current?.hash !== hash)
      operation.current = { hash, id: crypto.randomUUID() };
    return operation.current.id;
  }
  async function save() {
    if (!canWrite) throw new Error("Views are read-only.");
    const values: Record<string, unknown> = {};
    for (const field of table.columns.filter(
      (field) => !field.generated && (!editing || field.name !== "user_id"),
    )) {
      if (!(field.name in draft)) continue;
      const text = draft[field.name];
      if (nullFields.includes(field.name)) {
        if (!field.nullable) throw new Error(`${field.name} cannot be NULL.`);
        values[field.name] = null;
        continue;
      }
      if (text === "") {
        if (field.type === "text") values[field.name] = "";
        else if (field.nullable && !editing) continue;
        else
          throw new Error(
            `${field.name} needs a ${field.type} value or explicit NULL.`,
          );
        continue;
      }
      if (field.type === "boolean" && !["true", "false"].includes(text))
        throw new Error(`${field.name} must be true or false.`);
      if (
        /integer|double precision/.test(field.type) &&
        !Number.isFinite(Number(text))
      )
        throw new Error(`${field.name} must be a finite number.`);
      values[field.name] =
        field.type === "jsonb"
          ? JSON.parse(text)
          : field.type === "boolean"
            ? text === "true"
            : /integer|double precision/.test(field.type)
              ? Number(text)
              : text;
    }
    const input = {
      values,
      ...(editing
        ? {
            expected: Object.fromEntries(
              Object.keys(values).map((name) => [name, editing[name]]),
            ),
            expectedVersion: editingVersion,
          }
        : {}),
    };
    await apiClient[editing ? "patch" : "post"](
      `${base}/tables/${table.name}/rows${editing ? `/${editing.id}` : ""}`,
      input,
      { headers: { "Idempotency-Key": key(input) } },
    );
    operation.current = null;
    if (mounted.current) {
      setForm(false);
      setEditing(null);
      setEditingVersion(undefined);
      setDraft({});
      setNullFields([]);
      setNotice("Record saved.");
    }
  }
  const reset = () => {
    setPage(1);
    setSelected([]);
  };
  function addFilter() {
    try {
      const field = table.columns.find((field) => field.name === column);
      const value =
        field?.type === "jsonb" && !["is_null", "not_null"].includes(operator)
          ? JSON.parse(filterValue)
          : filterValue;
      setFilters((current) => [
        ...current,
        {
          column,
          operator,
          ...(!["is_null", "not_null"].includes(operator) ? { value } : {}),
        },
      ]);
      reset();
      setFilterValue("");
    } catch {
      setError("Enter valid JSON for this filter.");
    }
  }
  const pageCount = Math.max(1, Math.ceil((rows?.total || 0) / perPage));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold">{table.name}</h3>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={busy || loading || !ready}
            onClick={() => {
              setCell(null);
              setForm(false);
              setEditing(null);
              setEditingVersion(undefined);
              setError("");
              setRevision((value) => value + 1);
            }}
          >
            Refresh records
          </Button>
          <Button
            disabled={!canWrite || busy || !table.verified || !ready}
            onClick={() => {
              setEditing(null);
              setEditingVersion(undefined);
              setDraft({});
              setNullFields([]);
              operation.current = null;
              setForm(true);
            }}
          >
            Add row
          </Button>
        </div>
      </div>
      {(error || loadError) && (
        <p
          role="alert"
          className="rounded border border-danger bg-danger-soft p-3 text-sm text-danger-text"
        >
          {error || loadError}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-fg-muted">
          {notice}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <select
          aria-label="Filter column"
          value={column}
          onChange={(event) => {
            setColumn(event.target.value);
            setOperator("eq");
          }}
          className="rounded-md border border-line bg-surface-2 p-2 text-xs"
        >
          {table.columns.map((field) => (
            <option key={field.name} value={field.name}>
              {field.name} · {field.type}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter operator"
          value={operator}
          onChange={(event) => setOperator(event.target.value)}
          className="rounded-md border border-line bg-surface-2 p-2 text-xs"
        >
          {[
            ["eq", "equals"],
            ["ne", "not equal"],
            ...(table.columns.find((field) => field.name === column)?.type ===
            "text"
              ? [["contains", "contains"]]
              : []),
            ["gt", "greater than / after"],
            ["gte", "greater than or equal"],
            ["lt", "less than / before"],
            ["lte", "less than or equal"],
            ["is_null", "is null"],
            ["not_null", "is not null"],
          ].map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <Input
          aria-label="Filter value"
          className="max-w-xs"
          disabled={["is_null", "not_null"].includes(operator)}
          value={filterValue}
          onChange={(event) => setFilterValue(event.target.value)}
          placeholder="Filter value"
        />
        <Button
          variant="secondary"
          disabled={
            busy ||
            filters.length >= 8 ||
            (!filterValue && !["is_null", "not_null"].includes(operator))
          }
          onClick={addFilter}
        >
          Add filter
        </Button>
        {filters.length > 0 && (
          <Button
            variant="ghost"
            onClick={() => {
              setFilters([]);
              reset();
            }}
          >
            Clear filters
          </Button>
        )}
      </div>
      {filters.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {filters.map((filter, index) => (
            <li
              key={index}
              className="rounded border border-line px-2 py-1 text-xs"
            >
              <button
                aria-label={`Remove filter ${index + 1}`}
                onClick={() => {
                  setFilters((current) =>
                    current.filter((_, item) => item !== index),
                  );
                  reset();
                }}
              >
                {filter.column} {filter.operator}{" "}
                {show(filter.value).slice(0, 100)} ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <details className="text-xs">
          <summary className="cursor-pointer">Columns</summary>
          <div className="my-2 flex flex-wrap gap-3">
            {table.columns.map((field) => (
              <label key={field.name} className="flex gap-1">
                <input
                  type="checkbox"
                  checked={visible.includes(field.name)}
                  disabled={
                    visible.length === 1 && visible.includes(field.name)
                  }
                  onChange={(event) =>
                    setVisible((current) =>
                      event.target.checked
                        ? [...current, field.name]
                        : current.filter((name) => name !== field.name),
                    )
                  }
                />
                {field.name}
              </label>
            ))}
          </div>
        </details>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={!rows?.rows.length || busy}
            onClick={() => {
              if (rows)
                download(
                  [
                    visible.map(csvCell).join(","),
                    ...rows.rows.map((row) =>
                      visible.map((column) => csvCell(row[column])).join(","),
                    ),
                  ].join("\r\n"),
                  `${table.name}-page-${page}.csv`,
                  "text/csv;charset=utf-8",
                );
            }}
          >
            Export this page
          </Button>
          <Button
            variant="secondary"
            disabled={busy || !ready || !canManage}
            onClick={() =>
              void run(async () => {
                const input = {
                  kind: "csv",
                  table: table.name,
                  query: { ...query, columns: visible },
                };
                await apiClient.post(`${base}/operations`, {
                  ...input,
                  id: key(input),
                });
                operation.current = null;
                if (mounted.current) {
                  setNotice(
                    "Filtered CSV export queued. Download it from background operations below; all matching rows and selected columns are included.",
                  );
                }
              })
            }
          >
            Export all matching rows
          </Button>
          {selected.length > 0 && (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => setDeleteIds(selected)}
            >
              Delete {selected.length} selected
            </Button>
          )}
        </div>
      </div>
      {!canManage ? (
        <p className="rounded border border-line p-5 text-sm text-fg-muted">
          An owner or workspace admin must authorize access to application
          records.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-left text-sm">
            <thead className="bg-surface-2">
              <tr>
                <th className="px-3">
                  <input
                    type="checkbox"
                    aria-label="Select all rows on this page"
                    disabled={!canWrite || busy || !rows?.rows.length}
                    checked={Boolean(
                      rows?.rows.length && selected.length === rows.rows.length,
                    )}
                    onChange={(event) =>
                      setSelected(
                        event.target.checked
                          ? rows!.rows.map((row) => String(row.id))
                          : [],
                      )
                    }
                  />
                </th>
                {visible.map((name) => (
                  <th
                    key={name}
                    className="whitespace-nowrap px-3 py-3 font-medium"
                  >
                    <button
                      aria-label={`Sort by ${name}`}
                      onClick={() => {
                        if (orderBy === name) setDescending((value) => !value);
                        else {
                          setOrderBy(name);
                          setDescending(false);
                        }
                        reset();
                      }}
                    >
                      {name}
                      {orderBy === name ? (descending ? " ↓" : " ↑") : ""}
                    </button>
                    <span className="mt-1 block text-xs font-normal text-fg-muted">
                      {
                        table.columns.find((column) => column.name === name)
                          ?.type
                      }
                    </span>
                  </th>
                ))}
                <th className="px-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows?.rows.map((row) => (
                <tr key={String(row.id)} className="border-t border-line">
                  <td className="px-3">
                    <input
                      type="checkbox"
                      aria-label={`Select record ${row.id}`}
                      checked={selected.includes(String(row.id))}
                      disabled={busy || !canWrite}
                      onChange={(event) =>
                        setSelected((current) =>
                          event.target.checked
                            ? [...current, String(row.id)]
                            : current.filter((id) => id !== row.id),
                        )
                      }
                    />
                  </td>
                  {visible.map((name) => (
                    <td
                      key={name}
                      className="max-w-xs truncate px-3 py-3"
                      title={row[name] == null ? "NULL" : show(row[name])}
                      tabIndex={
                        !table.columns.find((field) => field.name === name)
                          ?.generated &&
                        !["id", "created_at", "user_id"].includes(name) &&
                        canWrite &&
                        ready
                          ? 0
                          : undefined
                      }
                      onKeyDown={(event) => {
                        if (event.target !== event.currentTarget) return;
                        if (
                          event.key === "Enter" &&
                          !busy &&
                          ready &&
                          canWrite &&
                          !table.columns.find((field) => field.name === name)
                            ?.generated &&
                          !["id", "user_id", "created_at"].includes(name)
                        ) {
                          event.preventDefault();
                          setCell({
                            row,
                            name,
                            text: show(row[name]),
                            isNull: row[name] == null,
                            version: rows?.versions?.[String(row.id)],
                          });
                        }
                      }}
                      onDoubleClick={() => {
                        if (
                          !table.columns.find((field) => field.name === name)
                            ?.generated &&
                          !["id", "user_id", "created_at"].includes(name) &&
                          !busy &&
                          ready &&
                          canWrite
                        ) {
                          setCell({
                            row,
                            name,
                            text: show(row[name]),
                            isNull: row[name] == null,
                            version: rows?.versions?.[String(row.id)],
                          });
                          operation.current = null;
                        }
                      }}
                    >
                      {cell?.row.id === row.id && cell?.name === name ? (
                        <div
                          className="min-w-52 space-y-2"
                          onKeyDown={(event) => {
                            if (event.key === "Escape" && !busy) {
                              event.stopPropagation();
                              setCell(null);
                            }
                            if (
                              event.key === "Enter" &&
                              !event.shiftKey &&
                              !busy
                            ) {
                              event.preventDefault();
                              void run(saveCell);
                            }
                          }}
                        >
                          <Input
                            autoFocus
                            aria-label={`Edit ${name}`}
                            value={cell.text}
                            disabled={busy || cell.isNull}
                            onChange={(event) =>
                              setCell({ ...cell, text: event.target.value })
                            }
                          />
                          {table.columns.find((field) => field.name === name)
                            ?.nullable && (
                            <label className="flex items-center gap-2 text-xs">
                              <input
                                type="checkbox"
                                checked={cell.isNull}
                                disabled={busy}
                                onChange={(event) =>
                                  setCell({
                                    ...cell,
                                    isNull: event.target.checked,
                                  })
                                }
                              />
                              SQL NULL
                            </label>
                          )}
                          <div className="flex gap-2">
                            <Button
                              size="sm"
                              disabled={busy}
                              onClick={() => void run(saveCell)}
                            >
                              Save
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => setCell(null)}
                            >
                              Cancel
                            </Button>
                          </div>
                        </div>
                      ) : row[name] == null ? (
                        <span className="text-fg-muted">NULL</span>
                      ) : (
                        show(row[name])
                      )}
                    </td>
                  ))}
                  <td className="px-3">
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy || !ready || !canWrite}
                        onClick={() => {
                          setEditing(row);
                          setEditingVersion(rows?.versions?.[String(row.id)]);
                          setDraft(
                            Object.fromEntries(
                              Object.entries(row).map(([key, value]) => [
                                key,
                                show(value),
                              ]),
                            ),
                          );
                          setNullFields(
                            table.columns
                              .filter((field) => row[field.name] == null)
                              .map((field) => field.name),
                          );
                          operation.current = null;
                          setForm(true);
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy || !ready || !canWrite}
                        onClick={() => setDeleteIds([String(row.id)])}
                      >
                        Delete
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows?.rows.length && (
            <p className="p-6 text-sm text-fg-muted">
              {loading
                ? "Loading records…"
                : "No records match this selection."}
            </p>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-fg-muted">
        <label>
          Rows per page{" "}
          <select
            aria-label="Rows per page"
            value={perPage}
            onChange={(event) => {
              setPerPage(Number(event.target.value));
              reset();
            }}
            className="rounded border border-line bg-surface-2 p-2"
          >
            {[10, 25, 50, 100].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        <span>
          {rows?.total
            ? `${(page - 1) * perPage + 1}–${Math.min(page * perPage, rows.total)} of ${rows.total}`
            : "0 records"}
        </span>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={page <= 1 || loading || busy}
            onClick={() => setPage((value) => value - 1)}
          >
            Previous
          </Button>
          <label>
            Page{" "}
            <input
              aria-label="Record page"
              type="number"
              min={1}
              max={pageCount}
              value={page}
              className="w-16 rounded border border-line bg-surface-2 p-2"
              onChange={(event) => {
                const next = Number(event.target.value);
                if (Number.isInteger(next) && next >= 1 && next <= pageCount)
                  setPage(next);
              }}
            />{" "}
            of {pageCount}
          </label>
          <Button
            variant="ghost"
            size="sm"
            disabled={page >= pageCount || loading || busy}
            onClick={() => setPage((value) => value + 1)}
          >
            Next
          </Button>
        </div>
      </div>
      {canManage && (
        <BackendOperations
          base={base}
          revision={revision}
          onlyKinds={["csv"]}
          onCompleted={() => setRevision((value) => value + 1)}
        />
      )}
      <Dialog
        open={form}
        onOpenChange={(open) => {
          if (!busy) setForm(open);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-auto">
          <DialogTitle>{editing ? "Edit record" : "Add record"}</DialogTitle>
          <DialogDescription>
            {editing
              ? "Ownership and generated values are preserved. If another request changed this row, refresh before saving."
              : table.access !== "public_read"
                ? "PostgreSQL supplies generated values. Choose the exact native account ID for this owned record."
                : "PostgreSQL supplies generated values. Choose an owner, or explicitly select NULL for an unowned public record."}
          </DialogDescription>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void run(save);
            }}
          >
            {table.columns
              .filter(
                (field) =>
                  !field.generated &&
                  (!editing || field.name !== "user_id") &&
                  (!editing || field.name in draft),
              )
              .map((field) => (
                <div key={field.name} className="space-y-1">
                  <Label htmlFor={`grid-${field.name}`}>
                    {field.name}
                    {field.nullable ? " (optional)" : ""}
                  </Label>
                  <Input
                    id={`grid-${field.name}`}
                    value={draft[field.name] ?? ""}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        [field.name]: event.target.value,
                      }))
                    }
                    placeholder={
                      field.type === "jsonb"
                        ? "JSON value"
                        : field.type === "boolean"
                          ? "true or false"
                          : field.type
                    }
                    required={
                      !nullFields.includes(field.name) &&
                      (!field.nullable ||
                        (field.name === "user_id" &&
                          table.access !== "public_read"))
                    }
                    disabled={busy || nullFields.includes(field.name)}
                  />
                  {field.nullable &&
                    !(
                      field.name === "user_id" && table.access !== "public_read"
                    ) && (
                      <label className="flex items-center gap-2 text-xs text-fg-muted">
                        <input
                          type="checkbox"
                          checked={nullFields.includes(field.name)}
                          disabled={busy}
                          onChange={(event) => {
                            setDraft((current) => ({
                              ...current,
                              [field.name]: current[field.name] ?? "",
                            }));
                            setNullFields((current) =>
                              event.target.checked
                                ? [...current, field.name]
                                : current.filter((name) => name !== field.name),
                            );
                          }}
                        />
                        Set SQL NULL
                      </label>
                    )}
                </div>
              ))}
            {error && (
              <p role="alert" className="text-sm text-danger-text">
                {error}
              </p>
            )}
            <div className="sticky bottom-0 flex justify-end gap-2 border-t border-line bg-surface-1 pt-4">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => setForm(false)}
              >
                Cancel
              </Button>
              <Button type="submit" loading={busy}>
                Save record
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={deleteIds.length > 0}
        onOpenChange={(open) => {
          if (!busy && !open) setDeleteIds([]);
        }}
        title={`Delete ${deleteIds.length} record${deleteIds.length === 1 ? "" : "s"}?`}
        description="This removes the selected application records. Recovery requires a suitable backup. Other projects and registered accounts are unchanged."
        confirmText="Delete selected records"
        onConfirm={() =>
          void run(async () => {
            const input = { ids: deleteIds };
            await apiClient.post(
              `${base}/tables/${table.name}/bulk-delete`,
              input,
              { headers: { "Idempotency-Key": key(input) } },
            );
            operation.current = null;
            if (mounted.current) {
              setDeleteIds([]);
              setSelected([]);
              setNotice("Selected records deleted.");
            }
          })
        }
      />
    </div>
  );
}
