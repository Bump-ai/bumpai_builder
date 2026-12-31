"use client";
import * as React from "react";
import { ChevronDown, ArrowLeft, RefreshCw } from "lucide-react";
import { apiClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { PolicyViewer } from "./policy-viewer";
import { RecordGrid } from "./record-grid";
import { SqlEditor } from "./sql-editor";
import { WorkloadPanel } from "./workload-panel";
import { BackendOperations } from "./backend-operations";
import { PortabilityExport } from "./portability-export";
import { DatabaseRemoval, RemovedDatabase } from "./database-lifecycle";
import { DatabaseRecovery } from "./database-recovery";
import { ProjectSecrets } from "./project-secrets";
import { CapabilityEnable } from "../capability-enable";
import { DatabaseTableCard } from "./database-table-card";
import type { AppDatabaseSchema, AppDatabaseState } from "@/types/app-database";
type Props = {
  projectId: string;
  active: boolean;
  generationDisabledReason?: string | null;
  onUpdateApp: (prompt: string) => void;
};
type View =
  | "overview"
  | "table"
  | "policies"
  | "backups"
  | "settings"
  | "sql"
  | "jobs"
  | "functions"
  | "secrets";
type Backup = {
  id: string;
  createdAt: string;
  revision: number;
  sizeBytes: number;
};
type Metrics = {
  measured: boolean;
  databaseHours: number | null;
  totals: { count: number; errors: number; durationMs: number };
  series: Array<{
    date: string;
    kind: string;
    count: number;
    errors: number;
    durationMs: number;
  }>;
};
const views: Record<string, string> = {
  jobs: "Jobs",
  sql: "SQL editor",
  functions: "Edge functions",
  backups: "Backups",
  policies: "Policies",
  settings: "Settings",
  secrets: "Secrets",
};
export function BumpDataPanel(props: Props) {
  return <DatabaseWorkspace key={props.projectId} {...props} />;
}
function DatabaseWorkspace({
  projectId,
  active,
  generationDisabledReason,
  onUpdateApp,
}: Props) {
  const base = `/api/projects/${projectId}/database`;
  const [state, setState] = React.useState<AppDatabaseState | null>(null),
    [schema, setSchema] = React.useState<AppDatabaseSchema | null>(null),
    [metrics, setMetrics] = React.useState<Metrics | null>(null),
    [backups, setBackups] = React.useState<Backup[]>([]),
    [view, setView] = React.useState<View>("overview"),
    [selected, setSelected] = React.useState(""),
    [search, setSearch] = React.useState("");
  const [loading, setLoading] = React.useState(true),
    [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState(""),
    [notice, setNotice] = React.useState(""),
    [revision, setRevision] = React.useState(0),
    [restore, setRestore] = React.useState<string | null>(null),
    [graphs, setGraphs] = React.useState(false);
  const mounted = React.useRef(true),
    pending = React.useRef(false),
    epoch = React.useRef(0);
  const operation = React.useRef<{ hash: string; id: string } | null>(null);
  async function queue(
    kind: "backup" | "restore" | "export",
    backupId?: string,
  ) {
    const input = {
        kind,
        ...(kind === "restore"
          ? { backupId, expectedRevision: schema?.revision, confirmed: true }
          : {}),
      },
      hash = JSON.stringify(input);
    if (operation.current?.hash !== hash)
      operation.current = { hash, id: crypto.randomUUID() };
    const value = await apiClient.post<{ id: string }>(`${base}/operations`, {
      ...input,
      id: operation.current.id,
    });
    operation.current = null;
    return value;
  }
  const readNavigation = React.useCallback(() => {
    const query = new URLSearchParams(window.location.search),
      next = query.get("dataView");
    if (next && ["overview", "table", ...Object.keys(views)].includes(next)) {
      setView(next as View);
      setSelected(query.get("dataTable") || "");
    }
  }, []);
  React.useEffect(() => {
    mounted.current = true;
    readNavigation();
    window.addEventListener("popstate", readNavigation);
    return () => {
      mounted.current = false;
      epoch.current++;
      window.removeEventListener("popstate", readNavigation);
    };
  }, [readNavigation]);
  function navigate(next: View, table = "") {
    setView(next);
    setSelected(table);
    setError("");
    setNotice("");
    const url = new URL(window.location.href);
    url.searchParams.set("dataView", next);
    if (table) url.searchParams.set("dataTable", table);
    else url.searchParams.delete("dataTable");
    window.history.replaceState(window.history.state, "", url);
  }
  React.useEffect(() => {
    if (!active || pending.current) return;
    let live = true;
    const request = ++epoch.current;
    setLoading(true);
    setError("");
    void (async () => {
      try {
        const next = await apiClient.get<AppDatabaseState>(`${base}/status`);
        if (!live || epoch.current !== request) return;
        setState(next);
        if (!next.canManage) {
          setMetrics(null);
          setBackups([]);
          setRestore(null);
        }
        if (["ready", "paused"].includes(next.status)) {
          const actual = await apiClient.get<AppDatabaseSchema>(
            `${base}/schema`,
          );
          if (!live || epoch.current !== request) return;
          setSchema(actual);
          if (next.canManage && view === "overview") {
            const value = await apiClient.get<Metrics>(`${base}/metrics`);
            if (live && epoch.current === request) setMetrics(value);
          }
          if (next.canManage && view === "backups") {
            const value = await apiClient.get<{ backups: Backup[] }>(
              `${base}/backups`,
            );
            if (live && epoch.current === request) setBackups(value.backups);
          }
        } else {
          setSchema(null);
          setMetrics(null);
          setBackups([]);
        }
      } catch (reason) {
        if (live && epoch.current === request) {
          setError(
            reason instanceof Error
              ? reason.message
              : "Database could not be loaded.",
          );
          setSchema(null);
          setMetrics(null);
          setBackups([]);
        }
      } finally {
        if (live && epoch.current === request) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [active, base, revision, view]);
  async function run(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    epoch.current++;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (reason) {
      if (mounted.current)
        setError(
          reason instanceof Error
            ? reason.message
            : "The backend operation failed.",
        );
    } finally {
      pending.current = false;
      if (mounted.current) {
        setBusy(false);
        setRevision((value) => value + 1);
      }
    }
  }
  const ask = (prompt: string) => {
    if (!generationDisabledReason && state?.canManage) onUpdateApp(prompt);
  };
  const table = schema?.tables.find((table) => table.name === selected);
  if (state && view !== "secrets" && ["not_created", "provisioning", "failed"].includes(state.status)) {
    const provisioning = state.status === "provisioning";
    const disabledReason = !state.canManage ? "Only project owners and workspace admins can enable the database."
      : !state.configured ? state.message || "Database setup is unavailable in this environment."
      : provisioning ? "Setup is in progress." : generationDisabledReason;
    return <CapabilityEnable capability="data" disabledReason={disabledReason} busy={busy}
      onEnable={() => ask("Enable Bump AI Database for this project.")}>
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      {state.status === "failed" && <p className="text-sm text-fg-muted">{state.message || "Setup did not complete. Try again."}</p>}
      {provisioning && <Button variant="secondary" size="sm" disabled={loading} onClick={() => setRevision(value => value + 1)}>Check status</Button>}
    </CapabilityEnable>;
  }
  return (
    <div className="h-full overflow-auto p-5">
      <div className="mx-auto flex max-w-5xl flex-col gap-5">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">{view === "settings" ? "Database settings" : "Database"}</h2>
            {state && view !== "settings" && (
              <>
                <p className="mt-1 text-sm text-fg-muted">
                  {state.status === "ready" || state.status === "paused" ? "Tables stored in " : "Provider: "}
                  <strong className="font-semibold text-fg">Bump AI Database</strong>
                </p>
                <p className="mt-2 text-xs text-fg-muted">
                  {state.status.replace("_", " ")} · {state.region} · isolated
                  project database
                </p>
              </>
            )}
          </div>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              size="sm"
              aria-label="Refresh database"
              disabled={busy || loading}
              onClick={() => setRevision((value) => value + 1)}
            >
              <RefreshCw />
              Refresh
            </Button>
            {state && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="secondary" size="sm">
                    Manage
                    <ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  {Object.entries(views)
                    .filter(
                      ([key]) => key !== "secrets" || state.canManageSecrets,
                    )
                    .map(([key, label]) => (
                      <DropdownMenuItem
                        key={key}
                        onSelect={() => navigate(key as View)}
                      >
                        {label}
                      </DropdownMenuItem>
                    ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </header>
        {view !== "overview" && (
          <div className="flex items-center gap-2 text-sm">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate("overview")}
            >
              <ArrowLeft />
              Database
            </Button>
            <span className="text-fg-muted">
              / {view === "table" ? selected : views[view]}
            </span>
            {table && view === "table" && <Button size="sm" variant="ghost" className="ml-auto"
              aria-label={`Copy table name ${table.name}`}
              onClick={() => void navigator.clipboard.writeText(table.name)
                .then(() => setNotice("Table name copied."))
                .catch(() => setError("Clipboard access was not available."))}>Copy table name</Button>}
          </div>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-md border border-danger bg-danger-soft p-3 text-sm text-danger-text"
          >
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="text-sm text-fg-muted">
            {notice}
          </p>
        )}
        {state?.policyWarning && (
          <div
            role="alert"
            className="rounded-md border border-danger bg-danger-soft p-3 text-sm text-danger-text"
          >
            <p className="font-medium">
              Website built with database policy warnings
            </p>
            <p>
              Policy checks for database revision {state.policyWarning.revision}{" "}
              remain unresolved. RLS is still enabled.
            </p>
            <ul className="mt-2 list-disc pl-5">
              {state.policyWarning.issues.map((issue, index) => (
                <li key={index}>{issue}</li>
              ))}
            </ul>
            <p className="mt-2">{state.policyWarning.recommendation}</p>
          </div>
        )}
        {state?.canManage && ["ready", "paused"].includes(state.status) && (
          <DatabaseRecovery
            base={base}
            revision={revision}
            onChanged={() => setRevision((value) => value + 1)}
          />
        )}
        {loading && !state ? (
          <p role="status">Loading database…</p>
        ) : state && view === "secrets" ? (
          <ProjectSecrets
            base={base}
            canManage={Boolean(state.canManageSecrets)}
          />
        ) : state &&
          ["removing", "removed", "purging"].includes(state.status) ? (
          <RemovedDatabase
            base={base}
            recoverUntil={state.recoverUntil}
            purgedAt={state.purgedAt}
            canManage={state.canManage}
            onChanged={() => setRevision((value) => value + 1)}
          />
        ) : (
          state && (
            <>
              {!state.canManage && (
                <p
                  role="status"
                  className="rounded border border-line p-3 text-sm"
                >
                  Project schema is visible. Only project owners and workspace
                  admins can manage records, recovery points and backend
                  settings.
                </p>
              )}
              {state.status === "paused" && (
                <p
                  role="status"
                  className="rounded border border-line p-3 text-sm"
                >
                  This backend is paused. App data and sign-in remain
                  unavailable until you resume it in Settings.
                </p>
              )}
              {view === "overview" && (
                <>
                  {state.canManage && (
                    <>
                      <div className="grid divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface-2 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
                        {[
                          [
                            "Measured requests",
                            metrics?.measured
                              ? String(metrics.totals.count)
                              : "No measurements yet",
                          ],
                          [
                            "Database hours",
                            metrics?.databaseHours == null ? "—" : `${Number(metrics.databaseHours.toFixed(2))} h`,
                          ],
                          [
                            "Errors",
                            metrics?.measured
                              ? String(metrics.totals.errors)
                              : "—",
                          ],
                          [
                            "Average request time",
                            metrics?.totals.count
                              ? `${Math.round(metrics.totals.durationMs / metrics.totals.count)} ms`
                              : "—",
                          ],
                        ].map(([label, value]) => (
                          <div
                            key={label}
                            className="p-4"
                          >
                            <p className="text-xs text-fg-muted">{label}</p>
                            <p className="mt-2 text-xl font-semibold">
                              {value}
                            </p>
                          </div>
                        ))}
                      </div>
                      <div className="flex items-center justify-between">
                        <p className="text-xs text-fg-muted">
                          Last 7 days · UTC. Database hours count the time this project’s database was enabled.
                        </p>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setGraphs((value) => !value)}
                        >
                          {graphs ? "Hide graphs" : "Show graphs"}
                        </Button>
                      </div>
                      {graphs && (
                        <div className="rounded-lg border border-line p-4">
                          <h3 className="text-sm font-medium">
                            Daily requests by service
                          </h3>
                          {metrics?.series.length ? (
                            <div className="mt-4 space-y-2">
                              {metrics.series.map((point) => (
                                <div
                                  key={`${point.date}-${point.kind}`}
                                  className="grid grid-cols-[9rem_1fr_3rem] items-center gap-3 text-xs"
                                >
                                  <span>
                                    {point.date} · {point.kind}
                                  </span>
                                  <span
                                    className="h-3 bg-brand"
                                    style={{
                                      width: `${Math.max(1, (point.count / Math.max(...metrics.series.map((row) => row.count))) * 100)}%`,
                                    }}
                                  />
                                  <span>{point.count}</span>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <p className="mt-4 text-sm text-fg-muted">
                              No measured requests in this range.
                            </p>
                          )}
                        </div>
                      )}
                    </>
                  )}
                  <div className="flex flex-wrap justify-between gap-3">
                    <Input
                      aria-label="Search database tables"
                      placeholder="Search tables…"
                      className="max-w-sm"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                    />
                    <Button
                      variant="secondary"
                      disabled={
                        !state.canManage ||
                        busy ||
                        state.status !== "ready" ||
                        Boolean(generationDisabledReason)
                      }
                      onClick={() =>
                        ask(
                          "Use Bump AI Database to infer and add the saved-data features this app needs. Inspect the live schema, plan privacy/shared/public access with plan_app_database_access from the app's purpose, and apply the reviewed managed migration. Use real queries and native accounts. Test intended collaboration and forbidden access, verify save/read/reload, and finish with build_project.",
                        )
                      }
                    >
                      Add or update app data
                    </Button>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {schema?.tables
                      .filter((table) =>
                        table.name.includes(search.toLowerCase()),
                      )
                      .map((table) => <DatabaseTableCard key={table.name} name={table.name}
                        detail={table.viewOf ? `Read-only view of ${table.viewOf}` : `${table.approximateRows} estimated rows`}
                        onOpen={() => navigate("table", table.name)} />)}
                    {!schema?.tables.some((table) =>
                      table.name.includes(search.toLowerCase()),
                    ) && (
                      <p className="p-6 text-sm text-fg-muted">
                        {search
                          ? "No tables match this search."
                          : "No application tables yet. Ask Bump what your app should save."}
                      </p>
                    )}
                  </div>
                </>
              )}
              {view === "table" &&
                (table ? (
                  <RecordGrid
                    key={`${projectId}/${table.name}`}
                    base={base}
                    table={table}
                    canManage={state.canManage}
                    ready={state.status === "ready"}
                  />
                ) : (
                  !loading && (
                    <p className="text-sm text-fg-muted">
                      This table is not present in the verified schema.
                    </p>
                  )
                ))}
              {view === "policies" && <PolicyViewer schema={schema} />}
              {view === "sql" && state.canManage && (
                <SqlEditor
                  base={base}
                  schema={schema}
                  canManage={state.canManage && state.status === "ready"}
                  onSchemaChanged={() => setRevision((value) => value + 1)}
                />
              )}
              {view === "backups" && state.canManage && (
                <section className="space-y-4">
                  <div className="flex flex-wrap justify-between gap-3">
                    <p className="max-w-2xl text-sm text-fg-muted">
                      Daily recovery points are retained for seven days. They
                      contain application records and protected accounts.
                      Compatible data restore keeps the current schema and app
                      code; it does not return the entire database to its
                      historical state. Restoring revokes app sessions and
                      creates a fresh safety backup. Archives stream in the
                      background, up to 512 MB uncompressed with a five-minute
                      snapshot limit.
                    </p>
                    <Button
                      loading={busy}
                      disabled={
                        !state.canManage || busy || state.status !== "ready"
                      }
                      onClick={() =>
                        void run(async () => {
                          await queue("backup");
                          if (mounted.current)
                            setNotice(
                              "Backup queued. Follow its progress below.",
                            );
                        })
                      }
                    >
                      Create backup
                    </Button>
                  </div>
                  {backups.map((backup) => (
                    <div
                      key={backup.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-line p-4"
                    >
                      <div>
                        <p className="text-sm font-medium">
                          {new Date(backup.createdAt).toLocaleString()}
                        </p>
                        <p className="mt-1 text-xs text-fg-muted">
                          Revision {backup.revision} ·{" "}
                          {(backup.sizeBytes / 1024).toFixed(1)} KB
                        </p>
                      </div>
                      <Button
                        variant="secondary"
                        disabled={busy || !state.canManage}
                        onClick={() => setRestore(backup.id)}
                      >
                        Restore
                      </Button>
                    </div>
                  ))}
                  {!backups.length && (
                    <p className="rounded border border-line p-5 text-sm text-fg-muted">
                      {loading
                        ? "Loading recovery points…"
                        : "No recovery points found."}
                    </p>
                  )}
                  {state.canManage && (
                    <BackendOperations
                      base={base}
                      revision={revision}
                      onCompleted={() => setRevision((value) => value + 1)}
                    />
                  )}
                  {state.canExportAccounts && (
                    <PortabilityExport
                      base={base}
                      disabled={busy || state.status !== "ready"}
                      onQueued={() => {
                        setNotice(
                          "Encrypted export queued. Keep your passphrase; download it from background operations.",
                        );
                        setRevision((value) => value + 1);
                      }}
                    />
                  )}
                </section>
              )}
              {view === "settings" && state.canManage && (
                <section className="space-y-5">
                  <div className="rounded-lg border border-line p-4">
                    <h3 className="font-medium">Export project data</h3>
                    <p className="mt-2 text-sm text-fg-muted">
                      Compressed JSON Lines with schema and all application
                      records. Account credentials and sessions are excluded.
                      Download expires after one hour.
                    </p>
                    <Button
                      className="mt-4"
                      variant="secondary"
                      disabled={
                        !state.canManage || busy || state.status !== "ready"
                      }
                      onClick={() =>
                        void run(async () => {
                          await queue("export");
                          if (mounted.current)
                            setNotice(
                              "Data export queued. Download it from background operations below.",
                            );
                        })
                      }
                    >
                      Export data
                    </Button>
                  </div>
                  {state.canManage && (
                    <BackendOperations
                      base={base}
                      onlyKinds={["export"]}
                      revision={revision}
                      onCompleted={() => setRevision((value) => value + 1)}
                    />
                  )}
                  <div className="rounded-lg border border-line p-4">
                    <h3 className="font-medium">
                      {state.status === "paused"
                        ? "Resume database"
                        : "Pause database"}
                    </h3>
                    <p className="mt-2 text-sm text-fg-muted">
                      Pausing preserves records and stops app data/sign-in.
                      Shared hosting’s fixed compute cost continues.
                    </p>
                    <Button
                      className="mt-4"
                      variant="secondary"
                      disabled={!state.canManage || busy}
                      onClick={() =>
                        void run(async () => {
                          await apiClient.post(`${base}/pause`, {
                            paused: state.status !== "paused",
                          });
                        })
                      }
                    >
                      {state.status === "paused" ? "Resume" : "Pause"}
                    </Button>
                  </div>
                  <DatabaseRemoval base={base} onChanged={() => setRevision((value) => value + 1)} />
                </section>
              )}
              {state.canManage && (view === "jobs" || view === "functions") && (
                <WorkloadPanel
                  key={`${projectId}/${view}`}
                  base={base}
                  kind={view}
                  canManage={state.canManage}
                  onAsk={() =>
                    ask(
                      view === "jobs"
                        ? "Set up the scheduled background work this app needs using manage_app_jobs and deployed Bump Functions. Use real schedules, explicit permissions and idempotent effects."
                        : "Implement the server-side actions this app needs using Bump Functions. Deploy an isolated version with explicit permissions, test a real invocation, and wire the maintained client.",
                    )
                  }
                  disabledReason={generationDisabledReason}
                />
              )}
            </>
          )
        )}
        <ConfirmDialog
          open={Boolean(restore)}
          onOpenChange={(open) => {
            if (!busy && !open) setRestore(null);
          }}
          title="Restore compatible application data?"
          description="This replaces records in the saved tables and registered account state. Current schema, code, Functions, Jobs and Secrets stay in place. Newer tables are retained when compatible; declared optional account links may clear, while required links or incompatible relationships block recovery. App sessions are revoked and a safety backup is kept. This is separate from reverting an app code checkpoint."
          confirmText="Restore data"
          onConfirm={() =>
            void run(async () => {
              await queue("restore", restore || undefined);
              if (mounted.current) {
                setRestore(null);
                setNotice(
                  "Recovery queued. Follow its progress in background operations.",
                );
              }
            })
          }
        />
      </div>
    </div>
  );
}
