"use client";
import * as React from "react";
import { apiClient, ApiError } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type {
  AppDatabaseSchema,
  AppDatabaseQueryResult,
} from "@/types/app-database";
type Query = {
  id: string;
  mode: string;
  status: string;
  tables: string[];
  rowCount?: number;
  durationMs?: number;
  createdAt: string;
  errorCode?: string;
};
type Request = {
  sql: string;
  parameters: unknown[];
  mode: "read" | "write";
  expectedAffectedRows: number;
  reviewToken?: string;
};
export function SqlEditor({
  base,
  schema,
  canManage,
  onSchemaChanged,
}: {
  base: string;
  schema: AppDatabaseSchema | null;
  canManage: boolean;
  onSchemaChanged?:()=>void;
}) {
  const [sql, setSql] = React.useState("SELECT 1 AS ready;"),
    [parameters, setParameters] = React.useState("[]"),
    [mode, setMode] = React.useState<"read" | "write"|'schema'>("read"),
    [expected, setExpected] = React.useState(1);
  const [result, setResult] = React.useState<
      (AppDatabaseQueryResult & { durationMs: number }) | null
    >(null),
    [history, setHistory] = React.useState<Query[]>([]),
    [error, setError] = React.useState(""),
    [busy, setBusy] = React.useState(false),
    [cancelling, setCancelling] = React.useState(false),
    [review, setReview] = React.useState<Request | null>(null),
    [revision, setRevision] = React.useState(0);
  const [schemaReview,setSchemaReview]=React.useState<{sql:string;token:string;tables:unknown[];revision:number;instructions:string[]}|null>(null),[notice,setNotice]=React.useState('');
  const active = React.useRef<{ base: string; id: string } | null>(null),
    context = React.useRef(base);
  const editor=React.useRef<HTMLTextAreaElement>(null),completionId=React.useId();
  const [completion,setCompletion]=React.useState<{start:number;end:number;options:string[];selected:number}|null>(null);
  function suggest(text=sql,end=editor.current?.selectionStart??sql.length){
    const prefix=text.slice(0,end).match(/[A-Za-z0-9_.]*$/)?.[0]??'',start=end-prefix.length;
    const names=[...new Set((schema?.tables??[]).flatMap(table=>[`app.${table.name}`,...table.columns.flatMap(column=>[column.name,`${table.name}.${column.name}`,`app.${table.name}.${column.name}`])]))];
    setCompletion({start,end,options:names.filter(name=>name.toLowerCase().startsWith(prefix.toLowerCase())).slice(0,12),selected:0});
  }
  function insertCompletion(value:string,range=completion){
    const start=range?.start??editor.current?.selectionStart??sql.length,end=range?.end??editor.current?.selectionEnd??sql.length;
    setSql(sql.slice(0,start)+value+sql.slice(end));setCompletion(null);
    requestAnimationFrame(()=>{editor.current?.focus();editor.current?.setSelectionRange(start+value.length,start+value.length);});
  }
  context.current = base;
  React.useEffect(() => {
    setResult(null);
    setHistory([]);
    setError("");
    setBusy(false);
    setCancelling(false);
    setReview(null);
    setSchemaReview(null);setNotice('');
    setCompletion(null);
    active.current = null;
  }, [base, canManage]);
  React.useEffect(() => {
    if (!canManage) return;
    let live = true;
    void apiClient
      .get<{ queries: Query[] }>(`${base}/sql/history`)
      .then((value) => {
        if (live) setHistory(value.queries);
      })
      .catch((reason) => {
        if (live) {setResult(null);setHistory([]);setError(reason.message);}
      });
    return () => {
      live = false;
    };
  }, [base, canManage, revision]);
  async function execute(input: Request) {
    if (busy || !canManage) return;
    const id = crypto.randomUUID(),
      request = { base, id };
    active.current = request;
    setReview(null);
    setBusy(true);
    setError("");
    setResult(null);
    setNotice('');
    try {
      const value = await apiClient.post<
        AppDatabaseQueryResult & { durationMs: number }
      >(`${base}/sql`, { ...input, id, confirmed: input.mode === "write" });
      if (active.current === request && context.current === base)
        setResult(value);
    } catch (reason) {
      if (active.current === request && context.current === base) {
        if (reason instanceof ApiError && [401, 403].includes(reason.status)) {
          setResult(null);
          setHistory([]);
          setReview(null);
        }
        setError(reason instanceof Error ? reason.message : "Query failed.");
      }
    } finally {
      if (active.current === request && context.current === base) {
        active.current = null;
        setBusy(false);
        setCancelling(false);
        setRevision((value) => value + 1);
      }
    }
  }
  async function run() {
    if(busy||active.current||!canManage)return;
    try {
      if(mode==='schema'){
        const value=await apiClient.post<NonNullable<typeof schemaReview>>(`${base}/sql/schema/review`,{sql});if(context.current===base){setSchemaReview(value);setError('');}return;
      }
      const values = JSON.parse(parameters);
      if (!Array.isArray(values))
        throw new Error("Parameters must be a JSON array.");
      const input = {
        sql,
        parameters: values,
        mode,
        expectedAffectedRows: expected,
      };
      if (mode === "write") {
        const reviewed = await apiClient.post<{ token: string }>(
          `${base}/sql/review`,
          input,
        );
        if (context.current === base)
          setReview({ ...input, reviewToken: reviewed.token });
      } else void execute(input);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Check query parameters.",
      );
    }
  }
  async function format() {
    try {
      const value = await apiClient.post<{ sql: string }>(
        mode==='schema'?`${base}/sql/schema/review`:`${base}/sql/format`,
        { sql, mode },
      );
      if (context.current === base) setSql(value.sql);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not format SQL.",
      );
    }
  }
  return (
    <div className="space-y-5">
      <p className="text-sm text-fg-muted">
        Run bounded SQL against this project’s application tables. Registered
        accounts use Users. Schema changes use managed migrations.
      </p>
      {notice&&<p role="status" className="rounded border border-line p-3 text-sm">{notice}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <select
          aria-label="SQL execution mode"
          disabled={busy || !canManage}
          value={mode}
          onChange={(event) => setMode(event.target.value as "read" | "write"|'schema')}
          className="rounded-md border border-line bg-surface-2 p-2 text-sm"
        >
          <option value="read">Read query</option>
          <option value="write">Change records</option>
          <option value="schema">Managed schema change</option>
        </select>
        {mode === "write" && (
          <label className="flex items-center gap-2 text-sm">
            Expected affected rows
            <Input
              aria-label="Expected affected rows"
              type="number"
              min={0}
              max={100}
              value={expected}
              disabled={busy}
              className="w-24"
              onChange={(event) => setExpected(Number(event.target.value))}
            />
          </label>
        )}
      </div>
      <textarea
        ref={editor}
        aria-label="SQL query"
        aria-autocomplete="list"
        aria-controls={completion?completionId:undefined}
        aria-activedescendant={completion?.options.length?`${completionId}-${completion.selected}`:undefined}
        spellCheck={false}
        className="min-h-52 w-full rounded-lg border border-line bg-surface-2 p-4 font-mono text-sm outline-none focus:border-brand"
        value={sql}
        disabled={busy || !canManage}
        onChange={(event) => {setSql(event.target.value);if(completion||event.target.value[event.target.selectionStart-1]==='.')suggest(event.target.value,event.target.selectionStart);}}
        onClick={()=>{if(completion)suggest();}}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
            event.preventDefault();
            setCompletion(null);void run();return;
          }
          if((event.ctrlKey||event.metaKey)&&event.code==='Space'){event.preventDefault();suggest();return;}
          if(completion){
            if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key))setCompletion(null);
            if(event.key==='Escape'){event.preventDefault();setCompletion(null);}
            if(['ArrowDown','ArrowUp'].includes(event.key)&&completion.options.length){event.preventDefault();setCompletion({...completion,selected:(completion.selected+(event.key==='ArrowDown'?1:-1)+completion.options.length)%completion.options.length});}
            if(['Enter','Tab'].includes(event.key)&&completion.options.length){event.preventDefault();insertCompletion(completion.options[completion.selected]);}
          }
        }}
      />
      {completion&&<div role="listbox" id={completionId} aria-label="SQL schema suggestions" className="max-h-56 overflow-auto rounded border border-line bg-surface-2 p-1">{completion.options.map((value,index)=><button key={value} id={`${completionId}-${index}`} role="option" aria-selected={completion.selected===index} className={`block w-full rounded px-3 py-2 text-left font-mono text-xs ${completion.selected===index?'bg-surface-3':''}`} onMouseDown={event=>event.preventDefault()} onClick={()=>insertCompletion(value)}>{value}</button>)}{!completion.options.length&&<p className="p-3 text-xs text-fg-muted">No matching managed table or column. Press Escape to dismiss.</p>}</div>}
      <p className="text-xs text-fg-muted">Ctrl/⌘ + Space: table/column suggestions · Enter/Tab: insert · Escape: dismiss.</p>
      <details className="text-sm">
        <summary>Tables and columns</summary>
        <div className="mt-3 flex flex-wrap gap-2">
          {schema?.tables.map((table) => (
            <button
              key={table.name}
              disabled={busy}
              className="rounded border border-line px-3 py-2 text-left text-xs"
              onClick={() => insertCompletion(`app.${table.name}`,null)}
            >
              <strong>{`app.${table.name}`}</strong>
              <span className="mt-1 block text-fg-muted">
                {table.columns.map((column) => column.name).join(", ")}
              </span>
            </button>
          ))}
        </div>
      </details>
      <label className="block space-y-2 text-sm">
        <span>Parameters · JSON array for $1, $2…</span>
        <Input
          aria-label="SQL parameters"
          className="font-mono"
          value={parameters}
          disabled={busy||mode==='schema'}
          onChange={(event) => setParameters(event.target.value)}
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          disabled={busy || !sql.trim() || !canManage}
          onClick={() => void format()}
        >
          Format SQL
        </Button>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setSql("");
            setResult(null);
            setError("");
          }}
        >
          Clear
        </Button>
        {busy&&mode==='schema'?<span role="status" className="text-sm text-fg-muted">Applying the reviewed atomic migration…</span>:busy ? (
          <Button
            variant="secondary"
            disabled={cancelling}
            onClick={() => {
              const request = active.current;
              if (!request) return;
              setCancelling(true);
              void apiClient
                .post(`${request.base}/sql/${request.id}/cancel`)
                .catch((reason) => {
                  if (context.current === base) {
                    setError(reason.message);
                    setCancelling(false);
                  }
                });
            }}
          >
            {cancelling ? "Cancelling…" : "Stop"}
          </Button>
        ) : (
          <Button disabled={!canManage || !sql.trim()} onClick={run}>
            {mode === "write" ? "Review write" : mode==='schema'?'Review schema change':"Run"}
          </Button>
        )}
        <span className="text-xs text-fg-muted">Ctrl/⌘ + Enter</span>
      </div>
      {error && (
        <p
          role="alert"
          className="rounded border border-danger bg-danger-soft p-3 text-sm text-danger-text"
        >
          {error}
        </p>
      )}
      <section className="space-y-3">
        <header className="flex justify-between">
          <h3 className="font-medium">Results</h3>
          {result && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                const cell = (value: unknown) => {
                  let text =
                    value == null
                      ? ""
                      : typeof value === "object"
                        ? JSON.stringify(value)
                        : String(value);
                  if (typeof value !== "number" && /^[=+\-@\t\r]/.test(text))
                    text = "'" + text;
                  return '"' + text.replace(/"/g, '""') + '"';
                };
                const csv = [
                  result.columns.map(cell).join(","),
                  ...result.rows.map((row) =>
                    result.columns.map((column) => cell(row[column])).join(","),
                  ),
                ].join("\r\n");
                const url = URL.createObjectURL(
                  new Blob(["\uFEFF" + csv], {
                    type: "text/csv;charset=utf-8",
                  }),
                );
                const link = document.createElement("a");
                link.href = url;
                link.download = "bump-query-results.csv";
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              Export displayed CSV
            </Button>
          )}
          {result && (
            <span className="text-xs text-fg-muted">
              {result.rowCount} rows · {result.durationMs} ms
              {result.truncated ? " · Result truncated" : ""}
            </span>
          )}
        </header>
        {result ? (
          <div className="max-h-96 overflow-auto rounded-lg border border-line">
            <table className="w-full text-left text-xs">
              <thead>
                <tr>
                  {result.columns.map((column) => (
                    <th
                      className="sticky top-0 border-b border-line bg-surface-2 p-3"
                      key={column}
                    >
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row, index) => (
                  <tr key={index}>
                    {result.columns.map((column) => (
                      <td
                        key={column}
                        className="max-w-sm whitespace-pre-wrap border-b border-line p-3"
                      >
                        {row[column] == null
                          ? "NULL"
                          : typeof row[column] === "object"
                            ? JSON.stringify(row[column])
                            : String(row[column])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {!result.rows.length && (
              <p className="p-5 text-sm text-fg-muted">
                Query completed. No rows returned.
              </p>
            )}
          </div>
        ) : (
          <p className="rounded-lg border border-line p-6 text-sm text-fg-muted">
            {busy
              ? "Running query…"
              : "Run a query to see real database results."}
          </p>
        )}
      </section>
      <section>
        <h3 className="font-medium">Recent queries</h3>
        <p className="mt-1 text-xs text-fg-muted">
          Query text and parameter values are not stored in history.
        </p>
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
          {history.map((query) => (
            <li
              key={query.id}
              className="flex flex-wrap justify-between gap-2 p-3 text-xs"
            >
              <span>
                {query.mode} ·{" "}
                {query.tables.join(", ") || "Constant expression"}
              </span>
              <span>
                {query.status} · {query.durationMs ?? "—"} ms ·{" "}
                {new Date(query.createdAt).toLocaleString()}
              </span>
            </li>
          ))}
          {!history.length && (
            <li className="p-4 text-xs text-fg-muted">
              No editor queries recorded yet.
            </li>
          )}
        </ul>
      </section>
      <ConfirmDialog
        open={Boolean(schemaReview)} onOpenChange={open=>!busy&&!open&&setSchemaReview(null)} title="Apply this managed schema change?" description={schemaReview?.instructions.join(' ')} confirmText="Apply migration" loading={busy}
        onConfirm={async()=>{
          if(!schemaReview||busy||active.current)return;const request={base,id:crypto.randomUUID()};active.current=request;setBusy(true);setError('');setResult(null);
          try{const value=await apiClient.post<AppDatabaseSchema>(`${base}/sql/schema`,{id:request.id,sql:schemaReview.sql,reviewToken:schemaReview.token,confirmed:true});if(active.current===request&&context.current===base){setSchemaReview(null);setNotice(`Managed schema updated to revision ${value.revision}.`);onSchemaChanged?.();}}
          catch(reason){if(active.current===request&&context.current===base)setError(reason instanceof Error?reason.message:'Migration failed.');}
          finally{if(active.current===request&&context.current===base){active.current=null;setBusy(false);setRevision(value=>value+1);}}
        }}
      >{error&&<p role="alert" className="text-sm text-danger-text">{error}</p>}<pre className="max-h-64 overflow-auto rounded border border-line p-3 text-xs">{JSON.stringify(schemaReview?.tables,null,2)}</pre></ConfirmDialog>
      <ConfirmDialog
        open={Boolean(review)}
        onOpenChange={(open) => !open && setReview(null)}
        title="Run this database write?"
        description={`This changes application records in this project. Expected affected rows: ${review?.expectedAffectedRows ?? 0}. A mismatch rolls back the transaction. Review the SQL and parameters before continuing.`}
        confirmText="Run write"
        onConfirm={() => {
          if (review) void execute(review);
        }}
      ><pre className="max-h-44 overflow-auto rounded border border-line p-3 text-xs">{review?.sql}</pre><pre className="max-h-32 overflow-auto rounded border border-line p-3 text-xs">{JSON.stringify(review?.parameters,null,2)}</pre></ConfirmDialog>
    </div>
  );
}
