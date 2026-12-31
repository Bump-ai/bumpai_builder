"use client";

import * as React from "react";
import { AlertCircle, ArrowLeft, ChevronLeft, ChevronRight, Database, ExternalLink, Plus, RefreshCw } from "lucide-react";
import type { SupabaseProjectState } from "@/types/supabase";
import type { SupabaseDataInstallationStatus, SupabaseDataRowsResponse, SupabaseDataSchema, SupabaseDataTable, SupabaseDataTableInput } from "@/types/supabase-data";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tag } from "@/components/ui/tag";
import { ensureLocalSupabaseConnection, getSupabaseState } from "@/lib/api/supabase";
import { addSupabaseDataColumns, createSupabaseDataTable, deleteSupabaseDataRow, getSupabaseDataSchema, getSupabaseDataStatus, insertSupabaseDataRow, listSupabaseDataRows, updateSupabaseDataRow } from "@/lib/api/supabase-data";
import { cn } from "@/lib/utils";
import { DataRowForm, DataSelect, DataTableForm } from "./data-forms";
import { DataRowsTable, DataSchemaTable } from "./data-tables";
import { authorizeDataConnection, DataConnection } from "./data-connection";

import { DataSetup, type DataSetupConfig } from "./data-setup";
import { BackendFeatureToggle } from "../backend-feature-toggle";
import { useBackendSetupPreference } from "@/hooks/use-backend-setup-preference";

type View = "browse" | "create" | "columns" | "insert" | "edit" | "connection";
type Row = Record<string, unknown>;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Data could not be loaded. Please try again.";

interface DataPanelProps {
  projectId: string;
  active: boolean;
  initialBuildPending?: boolean;
  onInitialConnectionUpdate?: (state: SupabaseProjectState) => void;
  onContinueWithoutDatabase?: () => void;
  generationDisabledReason?: string | null;
  isGenerating: boolean;
  generationError?: string | null;
  onBuildWithData: (config: DataSetupConfig) => boolean;
  onPreview: () => void;
  onPublish: () => void;
  canPublish: boolean;
  onOpenConnection: () => void;
}

/** Keep mounted while changing workspace tabs so drafts and in-flight work survive. */
export function DataPanel(props: DataPanelProps) {
  return <DataPanelContent key={props.projectId} {...props} />;
}

function DataPanelContent({ projectId, active, initialBuildPending, onInitialConnectionUpdate, onContinueWithoutDatabase, generationDisabledReason, isGenerating, generationError, onBuildWithData, onOpenConnection, onPreview, onPublish, canPublish }: DataPanelProps) {
  const setupPreference = useBackendSetupPreference(projectId, "data");
  const [state, setState] = React.useState<SupabaseProjectState | null>(null);
  const [workspace, setWorkspace] = React.useState<"setup" | "tables">("setup");
  const [installation, setInstallation] = React.useState<SupabaseDataInstallationStatus | null>(null);
  const [schema, setSchema] = React.useState<SupabaseDataSchema | null>(null);
  const [selectedName, setSelectedName] = React.useState("");
  const [tab, setTab] = React.useState("rows");
  const [view, setView] = React.useState<View>("browse");
  const [page, setPage] = React.useState(1);
  const [rows, setRows] = React.useState<SupabaseDataRowsResponse | null>(null);
  const [rowRevision, setRowRevision] = React.useState(0);
  const [loading, setLoading] = React.useState(false);
  const [rowsLoading, setRowsLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [rowError, setRowError] = React.useState<string | null>(null);
  const [mutationError, setMutationError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [editRow, setEditRow] = React.useState<Row | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<Row | null>(null);
  const titleId = React.useId();
  const tableSelectId = React.useId();
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const mountedRef = React.useRef(false);
  const previousGeneratingRef = React.useRef(isGenerating);
  const stateRef = React.useRef<SupabaseProjectState | null>(null);
  const selectedNameRef = React.useRef("");
  const bindingRef = React.useRef<string | null>(null);
  const schemaRequestRef = React.useRef(0);
  const rowRequestRef = React.useRef(0);
  const busyRef = React.useRef<string | null>(null);
  const focusHeadingRef = React.useRef(false);
  const deleteButtonsRef = React.useRef(new Map<string, HTMLButtonElement>());
  const deletedRowIdRef = React.useRef<string | null>(null);
  const table = schema?.tables.find((item) => item.name === selectedName) ?? null;
  const connected = Boolean(state?.connection && state.status === "connected");
  const canManage = connected && Boolean(state?.canManage);
  const verified = table?.policyStatus === "verified";
  const disabled = Boolean(busy) || loading;
  const showSetupToggle = installation?.status === "not_installed" && !initialBuildPending;
  const showWorkspace = setupPreference.restored && Boolean(installation) && (!showSetupToggle || setupPreference.enabled);

  React.useEffect(() => {
    if (initialBuildPending && state?.connection && state.status === "connected") onInitialConnectionUpdate?.(state);
  }, [initialBuildPending, state, onInitialConnectionUpdate]);

  React.useEffect(() => {
    if (active && focusHeadingRef.current) {
      headingRef.current?.focus();
      focusHeadingRef.current = false;
    }
  }, [active, view]);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      schemaRequestRef.current += 1;
      rowRequestRef.current += 1;
    };
  }, []);

  const navigate = (next: View) => {
    setMutationError(null);
    focusHeadingRef.current = true;
    setView(next);
  };

  const selectTable = React.useCallback((name: string) => {
    if (selectedNameRef.current === name) return;
    selectedNameRef.current = name;
    setSelectedName(name);
    setPage(1);
    setRows(null);
  }, []);

  const load = React.useCallback(async () => {
    if (busyRef.current) return;
    const request = ++schemaRequestRef.current;
    setLoading(true);
    setError(null);
    try {
      const [stateResult, statusResult] = await Promise.allSettled([
        getSupabaseState(projectId), getSupabaseDataStatus(projectId),
      ]);
      if (stateResult.status === "rejected") throw stateResult.reason;
      if (!mountedRef.current || schemaRequestRef.current !== request) return;
      const nextState = setupPreference.enabled || initialBuildPending
        ? await ensureLocalSupabaseConnection(projectId, stateResult.value)
        : stateResult.value;
      if (!mountedRef.current || schemaRequestRef.current !== request) return;
      const unavailableInstallation: SupabaseDataInstallationStatus = {
        status: "unavailable", requiredTables: [], previewHasData: null, previewVerified: false,
        reason: "The app's saved build could not be checked. Refresh to try again.",
      };
      // The first status check may have seen no connection. Verify it again
      // after auto-connecting so a restored backend does not need a false rebuild.
      const nextInstallation = nextState.connection?.projectRef !== stateResult.value.connection?.projectRef
        ? await getSupabaseDataStatus(projectId).catch(() => unavailableInstallation)
        : statusResult.status === "fulfilled" ? statusResult.value : unavailableInstallation;
      if (!mountedRef.current || schemaRequestRef.current !== request) return;
      const binding = nextState.connection?.projectRef ?? null;
      if (binding !== bindingRef.current) {
        bindingRef.current = binding;
        rowRequestRef.current += 1;
        setSchema(null);
        setInstallation(null);
        selectTable("");
        setRows(null);
        setPage(1);
        setView("browse");
        setEditRow(null);
        setDeleteTarget(null);
        setMutationError(null);
      }
      stateRef.current = nextState;
      setState(nextState);
      setInstallation(nextInstallation);
      if (!nextState.connection || nextState.status !== "connected" ||
          (nextInstallation.status === "not_installed" && !setupPreference.enabled && !initialBuildPending)) {
        rowRequestRef.current += 1;
        setSchema(null);
        selectTable("");
        setRows(null);
        return;
      }
      const next = await getSupabaseDataSchema(projectId);
      if (!mountedRef.current || schemaRequestRef.current !== request) return;
      setSchema(next);
      const previousSelection = selectedNameRef.current;
      if (!next.tables.some((item) => item.name === previousSelection)) {
        const nextSelection = next.tables[0]?.name ?? "";
        if (nextSelection !== previousSelection) selectTable(nextSelection);
        if (previousSelection) {
          setView("browse");
          setEditRow(null);
          setDeleteTarget(null);
        }
      }
      setRowRevision((current) => current + 1);
    } catch (reason) {
      if (mountedRef.current && schemaRequestRef.current === request) setError(errorMessage(reason));
    } finally {
      if (mountedRef.current && schemaRequestRef.current === request) setLoading(false);
    }
  }, [projectId, selectTable, setupPreference.enabled, initialBuildPending]);

  React.useEffect(() => {
    if (active && setupPreference.restored) void load();
  }, [active, load, setupPreference.restored]);

  React.useEffect(() => {
    const finished = previousGeneratingRef.current && !isGenerating;
    previousGeneratingRef.current = isGenerating;
    if (finished && stateRef.current) void load();
  }, [isGenerating, load]);

  React.useEffect(() => {
    const request = ++rowRequestRef.current;
    if (!showWorkspace || !connected || !state?.canManage || !selectedName || !verified) {
      setRows(null);
      setRowsLoading(false);
      return;
    }
    setRowsLoading(true);
    setRowError(null);
    void listSupabaseDataRows(projectId, selectedName, page).then((next) => {
      if (!mountedRef.current || rowRequestRef.current !== request) return;
      // A deletion can empty the last page; move to the previous real page.
      if (next.rows.length === 0 && page > 1) {
        setPage((current) => current - 1);
        return;
      }
      setRows(next);
    }).catch((reason: unknown) => {
      if (mountedRef.current && rowRequestRef.current === request) setRowError(errorMessage(reason));
    }).finally(() => {
      if (mountedRef.current && rowRequestRef.current === request) setRowsLoading(false);
    });
    return () => { rowRequestRef.current += 1; };
  }, [projectId, showWorkspace, connected, state?.canManage, selectedName, verified, page, rowRevision]);

  const mutate = async (operation: string, action: () => Promise<void>) => {
    if (!canManage || error || busyRef.current || loading) return;
    busyRef.current = operation;
    schemaRequestRef.current += 1;
    rowRequestRef.current += 1;
    setBusy(operation);
    setRowsLoading(false);
    setMutationError(null);
    setNotice(null);
    try {
      await action();
    } catch (reason) {
      if (mountedRef.current) setMutationError(errorMessage(reason));
    } finally {
      busyRef.current = null;
      if (mountedRef.current) {
        setBusy(null);
        setRowRevision((current) => current + 1);
      }
    }
  };

  const updateTable = (next: SupabaseDataTable) => setSchema((current) => ({
    tables: current?.tables.some((item) => item.name === next.name)
      ? current.tables.map((item) => item.name === next.name ? next : item)
      : [...(current?.tables ?? []), next],
  }));

  const saveTable = (input: SupabaseDataTableInput) => mutate(view === "columns" ? "columns" : "create", async () => {
    if (view === "columns" && !verified) return;
    const next = view === "columns"
      ? await addSupabaseDataColumns(projectId, input.name, input.columns)
      : await createSupabaseDataTable(projectId, input);
    if (!mountedRef.current) return;
    updateTable(next);
    selectTable(next.name);
    setTab(view === "columns" ? "schema" : "rows");
    setNotice(view === "columns" ? `Columns added to ${next.name}.` : `Table ${next.name} created.`);
    navigate("browse");
  });

  const saveRow = (values: Row) => mutate(view === "edit" ? "edit" : "insert", async () => {
    if (!table || !verified) return;
    if (view === "edit") {
      if (typeof editRow?.id !== "string") throw new Error("This row does not have an editable ID. Refresh the table and try again.");
      await updateSupabaseDataRow(projectId, table.name, editRow.id, values);
    } else await insertSupabaseDataRow(projectId, table.name, values);
    if (!mountedRef.current) return;
    setNotice(view === "edit" ? "Row updated." : "Row added.");
    if (view === "insert") setPage(1);
    setEditRow(null);
    navigate("browse");
  });

  const removeRow = () => mutate("delete", async () => {
    if (!table || !verified || typeof deleteTarget?.id !== "string") return;
    await deleteSupabaseDataRow(projectId, table.name, deleteTarget.id);
    if (!mountedRef.current) return;
    setDeleteTarget(null);
    setNotice("Row deleted.");
  });

  const reauthorize = async () => {
    if (busyRef.current || !state?.canAuthorizeAccount || !state.oauthConfigured) return;
    busyRef.current = "authorize";
    setBusy("authorize");
    setMutationError(null);
    try { await authorizeDataConnection(projectId); }
    catch (reason) { if (mountedRef.current) setMutationError(errorMessage(reason)); }
    finally { busyRef.current = null; if (mountedRef.current) setBusy(null); }
  };

  const reconnectAction = state?.canAuthorizeAccount && state.oauthConfigured && state.connection?.projectRef !== "local"
    ? <Button variant="secondary" size="sm" disabled={disabled} loading={busy === "authorize"} onClick={() => void reauthorize()}>Reconnect Supabase</Button>
    : undefined;
  const connectionUpdated = (next: SupabaseProjectState) => {
    stateRef.current = next;
    setState(next);
    navigate("browse");
    void load();
  };
  const title = workspace === "setup" ? "Data" : view === "create" ? "Create table" : view === "columns" ? "Add columns" : view === "insert" ? "Add row" : view === "edit" ? "Edit row" : view === "connection" ? "Database connection" : "Data";
  const currentRows = rows?.table.name === selectedName && rows.page === page ? rows : null;
  const hasCustomColumnSpace = (table?.columns.filter((column) => !["id", "created_at", "user_id"].includes(column.name)).length ?? 0) < 32;

  return (
    <section aria-labelledby={titleId} hidden={!active} className={cn("@container/data h-full min-h-0 min-w-0 flex-col bg-canvas", active ? "flex" : "hidden")}>
      <header className="flex-none border-b border-line px-4 py-4 @md/data:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            {workspace === "tables" && view !== "browse" && <Button variant="ghost" size="icon-sm" aria-label="Back to data" disabled={Boolean(busy)} onClick={() => navigate("browse")} className="-ml-2"><ArrowLeft /></Button>}
            <h2 id={titleId} ref={headingRef} tabIndex={-1} className="text-lg font-semibold tracking-tight text-fg outline-none">{title}</h2>
          </div>
          {!initialBuildPending && showWorkspace && <div className="inline-flex gap-1 rounded-md bg-surface-2 p-1" role="group" aria-label="Data workspace">
            <Button variant={workspace === "setup" ? "secondary" : "ghost"} size="sm" aria-pressed={workspace === "setup"} onClick={() => setWorkspace("setup")}>Setup</Button>
            <Button variant={workspace === "tables" ? "secondary" : "ghost"} size="sm" aria-pressed={workspace === "tables"} onClick={() => setWorkspace("tables")}>Tables</Button>
          </div>}
        </div>
        {showWorkspace && <p className="mt-1 break-words text-sm text-fg-muted">{initialBuildPending ? "Check your app's database connection." : workspace === "setup" ? "Bump works out what your app needs to save and connects it to real data." : view === "browse" ? state?.connection ? `Manage your app's data in ${state.connection.projectName}.` : "Give your app a database for the things it saves." : view === "create" ? "Define the information your app will save and who can access it." : view === "connection" ? "Manage the database connection for this app." : `Table: ${selectedName}`}</p>}
        {workspace === "tables" && view === "browse" && generationDisabledReason && connected && <p className="mt-2 text-xs text-fg-subtle">{generationDisabledReason}</p>}
      </header>

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-5 @md/data:px-6">
        <div className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-5">
          {error && <DataError message={error} onRetry={() => void load()} disabled={disabled} action={reconnectAction} />}
          {mutationError && <DataError message={mutationError} />}
          {notice && <p role="status" className="break-words text-sm text-fg-muted">{notice}</p>}

          {(!setupPreference.restored || !installation || !state) && !error && <DataLoading label="Checking app data…" />}
          {showSetupToggle && setupPreference.restored && state && <BackendFeatureToggle
            title="User data saving"
            description={setupPreference.enabled ? "Finish setup below to let your app save real information." : "Let people save information and return to it later. Turn this on when you're ready to set it up."}
            checked={setupPreference.enabled}
            onCheckedChange={(enabled) => { setupPreference.setEnabled(enabled); setWorkspace("setup"); navigate("browse"); }}
            disabled={disabled || isGenerating || !state.canManage}
          />}

          {initialBuildPending ? <div className="space-y-5">
            <div className="max-w-3xl">
              <h3 className="text-base font-semibold text-fg">Check your database connection</h3>
              <p className="mt-2 text-sm leading-relaxed text-fg-muted">Your database could not be prepared. Your app request is saved. Refresh the connection to try again.</p>
            </div>
            {state ? <DataConnection projectId={projectId} state={state} onConnected={connectionUpdated} onOpenConnection={onOpenConnection} initialBuild onContinueWithoutDatabase={onContinueWithoutDatabase} /> : !error ? <DataLoading label="Checking connection…" /> : null}
          </div> : showWorkspace ? <div hidden={workspace !== "setup"}>
            <DataSetup
              projectId={projectId}
              connection={state}
              installation={installation}
              loading={loading}
              isGenerating={isGenerating}
              generationError={generationError}
              generationDisabledReason={generationDisabledReason || (error ? "Refresh the database connection before updating your app." : null)}
              connectionContent={state ? <DataConnection projectId={projectId} state={state} onConnected={connectionUpdated} onOpenConnection={onOpenConnection} /> : <DataLoading label="Loading connection…" />}
              onGenerate={(config) => !disabled && !error && canManage && onBuildWithData(config)}
              onRefresh={() => void load()}
              onPreview={onPreview}
              onManage={() => { setWorkspace("tables"); navigate("browse"); }}
              onPublish={onPublish}
              canPublish={canPublish}
            />
          </div> : null}
          {showWorkspace && <div hidden={initialBuildPending || workspace !== "tables"} className="space-y-5">
          {!state && !error || loading && !schema && connected ? <DataLoading label="Loading app data…" />
            : state && (!connected || view === "connection") ? <DataConnection projectId={projectId} state={state} onConnected={connectionUpdated} onOpenConnection={onOpenConnection} />
              : view === "create" && canManage ? <DataTableForm busy={Boolean(busy)} disabled={loading || Boolean(error)} onCancel={() => navigate("browse")} onSubmit={saveTable} />
                : view === "columns" && table && canManage ? <DataTableForm key={table.name} table={table} busy={Boolean(busy)} disabled={loading || Boolean(error) || !verified} onCancel={() => navigate("browse")} onSubmit={saveTable} />
                  : (view === "insert" || view === "edit") && table && canManage ? <DataRowForm key={`${table.name}:${view}:${String(editRow?.id ?? "new")}`} table={table} row={view === "edit" ? editRow ?? undefined : undefined} busy={Boolean(busy)} disabled={loading || Boolean(error) || !verified} onCancel={() => navigate("browse")} onSubmit={saveRow} />
                    : connected && schema ? <>
                      <div className="flex flex-wrap items-end gap-3">
                        {schema.tables.length > 0 && <div className="min-w-0 flex-1 basis-44 space-y-2">
                          <Label htmlFor={tableSelectId}>Table</Label>
                          <DataSelect id={tableSelectId} value={selectedName} disabled={disabled} onChange={(event) => { selectTable(event.target.value); setNotice(null); setMutationError(null); }}>
                            {schema.tables.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
                          </DataSelect>
                        </div>}
                        <div className="flex flex-wrap items-center gap-2">
                          <Button variant="ghost" size="sm" disabled={disabled} onClick={() => void load()} loading={loading}><RefreshCw /> Refresh</Button>
                          {canManage && <Button variant="secondary" size="sm" disabled={disabled || Boolean(error)} onClick={() => { setNotice(null); navigate("create"); }}><Plus /> Create table</Button>}
                        </div>
                      </div>

                      {!schema.tables.length ? <EmptyState icon={<Database />} title="No app tables yet" description={canManage ? "Create a table to define what your app saves, or open Setup to let the builder connect your existing app." : "Tables created for this app will appear here. A project owner or workspace admin can create the first one."} />
                        : table && <>
                          <div className="flex flex-wrap items-center gap-2">
                            <Tag>{table.accessMode === "private" ? "Private per user" : "Public read"}</Tag>
                            <p className="text-xs text-fg-muted">{table.accessMode === "private" ? "App users can read and change only their own rows." : "Anyone can read. App users can change their own rows."}</p>
                          </div>
                          {!verified && <DataError message="This table's access rules or structure have changed outside Bump. Row access and editing are paused until the managed configuration is restored." />}
                          <Tabs value={tab} onValueChange={setTab} className="min-w-0">
                            <TabsList aria-label="Data table views">
                              <TabsTrigger value="rows">Rows</TabsTrigger>
                              <TabsTrigger value="schema">Schema</TabsTrigger>
                            </TabsList>
                            <TabsContent value="rows" className="mt-4 min-w-0 space-y-4">
                              {!state?.canManage ? <p className="rounded-md border border-line bg-surface-1 p-4 text-sm leading-relaxed text-fg-muted">Only project owners and workspace admins can view and edit app rows. You can browse the table&apos;s schema.</p>
                                : !verified ? null : <>
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <p className="text-xs text-fg-muted">{currentRows && !rowsLoading && !rowError ? `${currentRows.rows.length} ${currentRows.rows.length === 1 ? "row" : "rows"} on this page` : "App records"}</p>
                                    <Button size="sm" disabled={disabled || !canManage || Boolean(error)} onClick={() => { setEditRow(null); navigate("insert"); }}><Plus /> Add row</Button>
                                  </div>
                                  {rowError ? <DataError message={rowError} onRetry={() => setRowRevision((current) => current + 1)} disabled={disabled || rowsLoading} action={reconnectAction} />
                                    : rowsLoading || !currentRows ? <DataLoading label="Loading rows…" />
                                      : currentRows.rows.length ? <DataRowsTable table={table} rows={currentRows.rows} busy={disabled || !canManage || Boolean(error)} onEdit={(row) => { setEditRow(row); navigate("edit"); }} onDelete={(row) => { deletedRowIdRef.current = typeof row.id === "string" ? row.id : null; setMutationError(null); setDeleteTarget(row); }} deleteButtonsRef={deleteButtonsRef} />
                                        : <EmptyState title="No rows yet" description="Add a row here, or let people add records through your app." />}
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <Button variant="secondary" size="sm" disabled={page === 1 || disabled || rowsLoading} onClick={() => setPage((current) => current - 1)}><ChevronLeft /> Previous</Button>
                                    <p aria-live="polite" className="text-xs text-fg-muted">Page {page}</p>
                                    <Button variant="secondary" size="sm" disabled={!currentRows?.hasMore || disabled || rowsLoading || Boolean(rowError)} onClick={() => setPage((current) => current + 1)}>Next <ChevronRight /></Button>
                                  </div>
                                </>}
                            </TabsContent>
                            <TabsContent value="schema" className="mt-4 min-w-0 space-y-4">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-xs text-fg-muted">{table.columns.length} columns</p>
                                {canManage && <Button variant="secondary" size="sm" disabled={disabled || Boolean(error) || !verified || !hasCustomColumnSpace} onClick={() => navigate("columns")}><Plus /> Add columns</Button>}
                              </div>
                              <DataSchemaTable table={table} />
                              <p className="break-all text-xs text-fg-subtle">Database table: <code>{table.schema}.{table.physicalName}</code></p>
                            </TabsContent>
                          </Tabs>
                        </>}
                      {state?.connection && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4 text-xs text-fg-subtle">
                        <span>Showing tables managed for this app.</span>
                        <div className="flex flex-wrap items-center gap-3"><Button variant="ghost" size="sm" disabled={disabled} onClick={() => navigate("connection")}>Connection</Button>{state.connection.projectRef !== "local" && <a href={state.connection.dashboardUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-sm text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">Open in Supabase <ExternalLink className="size-3.5" /></a>}</div>
                      </div>}
                    </> : null}
          </div>}
        </div>
      </div>

      <ConfirmDialog open={active && Boolean(deleteTarget)} onOpenChange={(open) => { if (!open && !busyRef.current) setDeleteTarget(null); }} title="Delete this row?" description={`This permanently removes the row from ${table?.name ?? "this table"}. Your app will no longer be able to load it.`} confirmText="Delete row" icon="trash" loading={busy === "delete"} onConfirm={removeRow} onCloseAutoFocus={(event) => {
        event.preventDefault();
        if (!active) return;
        const button = deletedRowIdRef.current ? deleteButtonsRef.current.get(deletedRowIdRef.current) : null;
        (button && !button.disabled ? button : headingRef.current)?.focus();
      }}>{mutationError && deleteTarget && <p role="alert" className="break-words text-sm text-danger-text">{mutationError}</p>}</ConfirmDialog>
    </section>
  );
}

function DataLoading({ label }: { label: string }) {
  return <div role="status" className="flex items-center justify-center gap-2 py-16 text-sm text-fg-muted"><Spinner />{label}</div>;
}

function DataError({ message, onRetry, disabled, action }: { message: string; onRetry?: () => void; disabled?: boolean; action?: React.ReactNode }) {
  return <div role="alert" className="min-w-0 rounded-md border border-line bg-surface-1 p-3 text-sm text-danger-text"><div className="flex items-start gap-2"><AlertCircle className="mt-0.5 size-4 shrink-0" /><span className="min-w-0 flex-1 break-words">{message}</span></div>{(onRetry || action) && <div className="mt-2 flex flex-wrap justify-end gap-2">{onRetry && <Button variant="ghost" size="sm" onClick={onRetry} disabled={disabled}>Retry</Button>}{action}</div>}</div>;
}
