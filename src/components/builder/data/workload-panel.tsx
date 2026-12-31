"use client";
import * as React from "react";
import { apiClient, ApiError } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
type Scope = { table: string; actions: string[] };
type Version = {
  id: string;
  hash: string;
  auth: string;
  userScopes: Scope[];
  serviceScopes: Scope[];
  sourcePath?: string;
  createdAt: string;
};
type Invocation = {
  id: string;
  version: string;
  status: string;
  kind: string;
  durationMs?: number;
  errorCode?: string;
  createdAt: string;
  logs: Array<{ at: string; message: string }>;
};
type Occurrence = {
  id: string;
  scheduledAt: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string;
  invocationId?: string;
  errorCode?: string;
  durationMs?: number;
  version: string;
  manual: boolean;
};
type Entry = {
  id?: string;
  name: string;
  status?: string;
  revision: number;
  activeVersion?: string;
  updatedAt: string;
  invocations?: number;
  successRate?: number | null;
  functionName?: string;
  schedule?: string;
  timeZone?: string;
  enabled?: boolean;
  lastRunAt?: string;
  nextRunAt?: string;
  maxAttempts?: number;
  endpoint?:string;
};
type Detail = Omit<Entry, "invocations"> & {
  range?:{from:string;to:string};
  versions?: Version[];
  invocations?: Invocation[];
  occurrences?: Occurrence[];
  metrics?: {
    count: number;
    errors: number;
    averageMs: number | null;
    successRate: number | null;
    series: Array<{ at: string; count: number; errors: number }>;
  };
};
const date = (value?: string) =>
  value ? new Date(value).toLocaleString() : "—";
const short = (value?: string) => (value ? `${value.slice(0, 8)}…` : "—");
const field = "rounded-md border border-line bg-surface-2 p-2 text-sm";
export function WorkloadPanel({
  base,
  kind,
  canManage,
  onAsk,
  disabledReason,
}: {
  base: string;
  kind: "jobs" | "functions";
  canManage: boolean;
  onAsk: () => void;
  disabledReason?: string | null;
}) {
  const [items, setItems] = React.useState<Entry[] | null>(null),
    [selected, setSelected] = React.useState<string | null>(null),
    [detail, setDetail] = React.useState<Detail | null>(null),
    [revision, setRevision] = React.useState(0),
    [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState(""),
    [notice, setNotice] = React.useState("");
  const [period, setPeriod] = React.useState("7"),
    [customFrom, setCustomFrom] = React.useState(""),
    [customTo, setCustomTo] = React.useState(""),
    [appliedRange, setAppliedRange] = React.useState("");
  const [source, setSource] = React.useState<{
      id: string;
      text: string;
    } | null>(null),
    [rollback, setRollback] = React.useState<Version | null>(null),
    [test, setTest] = React.useState(false),
    [testInput, setTestInput] = React.useState("{}"),
    [testResult, setTestResult] = React.useState<unknown>(undefined),
    [remove, setRemove] = React.useState(false),
    [runNow, setRunNow] = React.useState(false);
  const context = React.useRef(0),
    pending = React.useRef(false);
  const testOperation = React.useRef<{ key: string; id: string } | null>(null),
    manualOperation = React.useRef<{ key: string; id: string } | null>(null);
  function operation(
    ref: React.RefObject<{ key: string; id: string } | null>,
    key: string,
  ) {
    if (ref.current?.key !== key)
      ref.current = { key, id: crypto.randomUUID() };
    return ref.current.id;
  }
  React.useEffect(() => {
    context.current++;
    setSource(null);
    setRollback(null);
    setTest(false);
    setRunNow(false);
    setRemove(false);
    setTestResult(undefined);
    testOperation.current = null;
    manualOperation.current = null;
  }, [selected]);
  React.useEffect(() => {
    context.current++;
    setItems(null);
    setDetail(null);
    setSelected(null);
    setSource(null);
    setTestResult(undefined);
    setError("");
    setBusy(false);
    return () => {
      context.current++;
    };
  }, [base, kind, canManage]);
  React.useEffect(() => {
    if (!canManage) return;
    let live = true;
    setError("");
    void apiClient
      .get<Record<string, Entry[]>>(`${base}/${kind}`)
      .then((value) => {
        if (live) setItems(value[kind]);
      })
      .catch((reason) => {
        if (live) {
          setItems(null);
          setDetail(null);
          setError(reason.message);
        }
      });
    return () => {
      live = false;
    };
  }, [base, kind, canManage, revision]);
  React.useEffect(() => {
    if (!selected || !canManage) {
      setDetail(null);
      return;
    }
    let live = true;
    setDetail(null);
    setSource(null);
    setError("");
    const range =
      kind === "functions"
        ? period === "custom"
          ? appliedRange
          : `?from=${encodeURIComponent(new Date(Date.now() - Number(period) * 86400000).toISOString())}&to=${encodeURIComponent(new Date().toISOString())}`
        : "";
    void apiClient
      .get<Detail>(`${base}/${kind}/${selected}${range}`)
      .then((value) => {
        if (live) setDetail(value);
      })
      .catch((reason) => {
        if (live) {
          setDetail(null);
          setError(reason.message);
        }
      });
    return () => {
      live = false;
    };
  }, [base, kind, selected, canManage, revision, period, appliedRange]);
  async function run(action: () => Promise<void>) {
    if (pending.current || !canManage) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    const epoch = context.current;
    try {
      await action();
      if (context.current === epoch) setRevision((value) => value + 1);
    } catch (reason) {
      if (context.current === epoch) {
        if (reason instanceof ApiError && [401, 403].includes(reason.status)) {
          setItems(null);
          setDetail(null);
          setSource(null);
          setTestResult(undefined);
          setTest(false);
          setRollback(null);
          setRunNow(false);
          setRemove(false);
        }
        setError(
          reason instanceof Error ? reason.message : "The action failed.",
        );
      }
    } finally {
      pending.current = false;
      if (context.current === epoch) setBusy(false);
    }
  }
  const mutate = async (path: string, input: unknown) => {
    const epoch = context.current;
    await apiClient.patch(path, input);
    return context.current === epoch;
  };
  const functions = kind === "functions",
    activeVersion = detail?.versions?.find(
      (version) => version.id === detail.activeVersion,
    );
  const heading = functions ? "Functions" : "Jobs";
  const endpoint = functions?(detail?.endpoint??''):'';
  if (!canManage)
    return (
      <p className="rounded-lg border border-line p-5 text-sm text-fg-muted">
        Only project owners and workspace admins can inspect backend workloads.
      </p>
    );
  return (
    <section className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold">{detail?.name || heading}</h3>
          <p className="mt-1 max-w-2xl text-sm text-fg-muted">
            {functions
              ? "Versioned regional server functions with explicit permissions. Invocation history is retained for seven days."
              : "Durable cron work continues when the editor and Vite runner are closed. Run history is retained for 30 days."}
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => setRevision((value) => value + 1)}
          >
            Refresh
          </Button>
          <Button disabled={busy || Boolean(disabledReason)} onClick={onAsk}>
            Ask Bump to add {functions ? "a function" : "a job"}
          </Button>
        </div>
      </header>
      {error && (
        <p
          role="alert"
          className="rounded border border-danger p-3 text-sm text-danger-text"
        >
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-fg-muted">
          {notice}
        </p>
      )}
      {selected && (
        <Button
          variant="ghost"
          onClick={() => {
            setSelected(null);
            setDetail(null);
            setSource(null);
            setTestResult(undefined);
          }}
        >
          ← All {kind}
        </Button>
      )}
      {!selected ? (
        items ? (
          <div className="overflow-auto rounded-lg border border-line">
            <table className="w-full text-left text-sm">
              <thead className="bg-surface-2">
                <tr>
                  {(functions
                    ? [
                        "Name",
                        "Status",
                        "Invocations · 7 days",
                        "Success rate",
                        "Updated",
                      ]
                    : ["Name", "Schedule", "Status", "Last run"]
                  ).map((label) => (
                    <th key={label} className="p-3">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr
                    className="border-t border-line"
                    key={item.id || item.name}
                  >
                    <td className="p-3">
                      <button
                        className="font-medium hover:underline"
                        onClick={() => setSelected(item.id || item.name)}
                      >
                        {item.name}
                      </button>
                    </td>
                    {functions ? (
                      <>
                        <td className="p-3">{item.status}</td>
                        <td className="p-3">{item.invocations || 0}</td>
                        <td className="p-3">
                          {item.successRate == null
                            ? "—"
                            : `${item.successRate}%`}
                        </td>
                        <td className="p-3">{date(item.updatedAt)}</td>
                      </>
                    ) : (
                      <>
                        <td className="p-3 font-mono text-xs">
                          {item.schedule}
                          <span className="mt-1 block font-sans text-fg-muted">
                            {item.timeZone}
                          </span>
                        </td>
                        <td className="p-3">
                          <Button
                            variant="ghost"
                            disabled={busy}
                            onClick={() =>
                              void run(async () => {
                                await mutate(`${base}/jobs/${item.id}`, {
                                  enabled: !item.enabled,
                                  expectedRevision: item.revision,
                                });
                              })
                            }
                          >
                            {item.enabled ? "Disable" : "Enable"}
                          </Button>
                        </td>
                        <td className="p-3">
                          {item.lastRunAt ? date(item.lastRunAt) : "Never"}
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {!items.length && (
              <p className="p-6 text-sm text-fg-muted">
                No {kind} yet. Ask Bump to implement the backend behavior your
                app needs.
              </p>
            )}
          </div>
        ) : (
          !error && (
            <p role="status" className="p-5 text-sm text-fg-muted">
              Loading {kind}…
            </p>
          )
        )
      ) : detail ? (
        <>
          {functions ? (
            <>
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line p-4">
                <span className="rounded bg-surface-2 px-2 py-1 text-xs">
                  {detail.status}
                </span>
                <code className="min-w-0 flex-1 break-all text-xs">
                  {endpoint}
                </code>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(endpoint)
                      .then(() => setNotice("Endpoint copied."))
                      .catch(() =>
                        setError("The endpoint could not be copied."),
                      )
                  }
                >
                  Copy endpoint
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setTestInput("{}");
                    setTestResult(undefined);
                    setTest(true);
                  }}
                >
                  Test invocation
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await mutate(`${base}/functions/${detail.name}`, {
                        status:
                          detail.status === "active" ? "paused" : "active",
                        expectedRevision: detail.revision,
                      });
                    })
                  }
                >
                  {detail.status === "active" ? "Pause" : "Resume"}
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="text-sm">
                  Invocation period{" "}
                  <select
                    aria-label="Invocation period"
                    value={period}
                    className={field}
                    onChange={(event) => setPeriod(event.target.value)}
                  >
                    <option value="1">Last 24 hours</option>
                    <option value="7">Last 7 days</option>
                    <option value="custom">Custom</option>
                  </select>
                </label>
                {period === "custom" && (
                  <>
                    <Input
                      aria-label="Invocation start"
                      type="datetime-local"
                      value={customFrom}
                      onChange={(event) => setCustomFrom(event.target.value)}
                    />
                    <Input
                      aria-label="Invocation end"
                      type="datetime-local"
                      value={customTo}
                      onChange={(event) => setCustomTo(event.target.value)}
                    />
                    <Button
                      variant="secondary"
                      onClick={() => {
                        const from = new Date(customFrom),
                          to = new Date(customTo);
                        if (
                          !Number.isFinite(from.getTime()) ||
                          !Number.isFinite(to.getTime())
                        ) {
                          setError("Choose valid start and end times.");
                          return;
                        }
                        setAppliedRange(
                          `?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`,
                        );
                      }}
                    >
                      Apply range
                    </Button>
                  </>
                )}
              </div>
              {detail.metrics && (
                <>
                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                    {[
                      ["Invocations", detail.metrics.count],
                      ["Errors", detail.metrics.errors],
                      [
                        "Success rate",
                        detail.metrics.successRate == null
                          ? "—"
                          : `${detail.metrics.successRate}%`,
                      ],
                      [
                        "Average duration",
                        detail.metrics.averageMs == null
                          ? "—"
                          : `${Math.round(detail.metrics.averageMs)} ms`,
                      ],
                    ].map(([label, value]) => (
                      <div
                        key={String(label)}
                        className="rounded-lg border border-line p-4"
                      >
                        <p className="text-xs text-fg-muted">{label}</p>
                        <p className="mt-2 text-xl font-semibold">{value}</p>
                      </div>
                    ))}
                  </div>
                  {detail.range&&<p className="text-xs text-fg-muted">Measured interval: {date(detail.range.from)} – {date(detail.range.to)}</p>}
                  <InvocationChart series={detail.metrics.series} />
                </>
              )}
              <div className="grid gap-4 lg:grid-cols-2">
                <Scopes
                  title="App-user permissions · native RLS"
                  scopes={activeVersion?.userScopes || []}
                />
                <Scopes
                  title="Jobs and creator tests · service permissions"
                  scopes={activeVersion?.serviceScopes || []}
                />
              </div>
              <details className="rounded-lg border border-line p-4">
                <summary className="cursor-pointer text-sm font-medium">
                  Versions and source
                </summary>
                <div className="mt-4 divide-y divide-line">
                  {detail.versions?.map((version) => (
                    <div
                      key={version.id}
                      className="flex flex-wrap items-center gap-3 py-3 text-xs"
                    >
                      <div className="flex-1">
                        <code title={version.id}>{short(version.id)}</code>
                        {version.id === detail.activeVersion && (
                          <span className="ml-2 text-success-text">Active</span>
                        )}
                        <p className="mt-1 text-fg-muted">
                          {date(version.createdAt)} · {version.auth} ·{" "}
                          {version.sourcePath || "API deployment"}
                        </p>
                        <p className="mt-1 break-all font-mono text-fg-muted">
                          sha256:{version.hash}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            const epoch = context.current;
                            const value = await apiClient.get<{
                              source: string;
                            }>(
                              `${base}/functions/${detail.name}/versions/${version.id}/source`,
                            );
                            if (context.current === epoch)
                              setSource({ id: version.id, text: value.source });
                          })
                        }
                      >
                        View source
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy || version.id === detail.activeVersion}
                        onClick={() => setRollback(version)}
                      >
                        Activate version
                      </Button>
                    </div>
                  ))}
                </div>
              </details>
              <h4 className="text-sm font-medium">
                Latest 50 invocations in this period
              </h4>
              <div className="space-y-2">
                {(detail.invocations ?? []).map((invocation) => (
                  <details
                    key={invocation.id}
                    className="rounded-lg border border-line p-3 text-xs"
                  >
                    <summary className="flex cursor-pointer flex-wrap items-center gap-4">
                      <span className="font-medium">{invocation.status}</span>
                      <span>{date(invocation.createdAt)}</span>
                      <span>{invocation.kind}</span>
                      <span>
                        {invocation.durationMs == null
                          ? "—"
                          : `${invocation.durationMs} ms`}
                      </span>
                      <code title={invocation.id}>{short(invocation.id)}</code>
                    </summary>
                    <p className="mt-3 break-all">
                      Invocation {invocation.id} · version {invocation.version}
                    </p>
                    {invocation.errorCode && (
                      <p className="mt-2 text-danger-text">
                        {invocation.errorCode}
                      </p>
                    )}
                    <div className="mt-3 max-h-64 space-y-2 overflow-auto rounded bg-surface-2 p-3 font-mono">
                      {invocation.logs?.length ? (
                        invocation.logs.map((log, index) => (
                          <p
                            key={index}
                            className="whitespace-pre-wrap break-all"
                          >
                            <time>{date(log.at)}</time> {log.message}
                          </p>
                        ))
                      ) : (
                        <p className="text-fg-muted">
                          No retained application logs.
                        </p>
                      )}
                    </div>
                  </details>
                ))}
                {!detail.invocations?.length && (
                  <p className="rounded-lg border border-line p-5 text-sm text-fg-muted">
                    No invocations in this period. Success rate is unavailable
                    until a run completes.
                  </p>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-line p-4">
                <div className="space-y-2 text-sm">
                  <p>
                    <code>{detail.schedule}</code> · {detail.timeZone}
                  </p>
                  <p>
                    Function <strong>{detail.functionName}</strong> ·{" "}
                    {detail.enabled ? "Enabled" : "Disabled"} · up to{" "}
                    {detail.maxAttempts} attempts
                  </p>
                  <p className="text-xs text-fg-muted">
                    Next scheduled run:{" "}
                    {detail.enabled ? date(detail.nextRunAt) : "Disabled"}.
                    Overlapping runs wait; missed periods older than five
                    minutes are skipped.
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button disabled={busy} onClick={() => setRunNow(true)}>
                    Run now
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await mutate(`${base}/jobs/${detail.id}`, {
                          enabled: !detail.enabled,
                          expectedRevision: detail.revision,
                        });
                      })
                    }
                  >
                    {detail.enabled ? "Disable" : "Enable"}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setRemove(true)}
                  >
                    Remove job
                  </Button>
                </div>
              </div>
              <h4 className="text-sm font-medium">Latest 50 runs</h4>
              <div className="overflow-auto rounded-lg border border-line">
                <table className="w-full text-left text-xs">
                  <thead className="bg-surface-2">
                    <tr>
                      {[
                        "Scheduled time",
                        "Status",
                        "Attempts",
                        "Duration",
                        "Details",
                      ].map((label) => (
                        <th key={label} className="p-3">
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {detail.occurrences?.map((row) => (
                      <tr key={row.id} className="border-t border-line">
                        <td className="p-3">
                          {date(row.scheduledAt)}
                          {row.manual && (
                            <span className="mt-1 block text-fg-muted">
                              Manual run
                            </span>
                          )}
                        </td>
                        <td className="p-3">
                          {row.status}
                          {row.status === "retry_wait" && (
                            <span className="mt-1 block text-fg-muted">
                              Retry {date(row.nextAttemptAt)}
                            </span>
                          )}
                        </td>
                        <td className="p-3">
                          {row.attempts}/{row.maxAttempts}
                        </td>
                        <td className="p-3">
                          {row.durationMs == null
                            ? "—"
                            : `${row.durationMs} ms`}
                        </td>
                        <td className="p-3">
                          <details>
                            <summary className="cursor-pointer">
                              Run details
                            </summary>
                            <div className="mt-2 max-w-xs space-y-2 break-all">
                              <p>Run {row.id}</p>
                              <p>Version {row.version}</p>
                              {row.invocationId && (
                                <p>Invocation {row.invocationId}</p>
                              )}
                              {row.errorCode && (
                                <p className="text-danger-text">
                                  {row.errorCode}
                                </p>
                              )}
                              {row.status === "failed" &&
                                row.attempts < row.maxAttempts && (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={busy}
                                    onClick={() =>
                                      void run(async () => {
                                        await apiClient.post(
                                          `${base}/job-runs/${row.id}/retry`,
                                        );
                                      })
                                    }
                                  >
                                    Retry this run
                                  </Button>
                                )}
                            </div>
                          </details>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!detail.occurrences?.length && (
                  <p className="p-5 text-sm text-fg-muted">No runs yet.</p>
                )}
              </div>
            </>
          )}
        </>
      ) : (
        !error && (
          <p role="status" className="p-5 text-sm text-fg-muted">
            Loading details…
          </p>
        )
      )}
      <Dialog
        open={Boolean(source)}
        onOpenChange={(open) => {
          if (!open) setSource(null);
        }}
      >
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-auto">
          <DialogTitle>Deployed source · {short(source?.id)}</DialogTitle>
          <DialogDescription>
            This is the immutable stored version. Edit the source in the project
            and deploy a new version to make changes.
          </DialogDescription>
          <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded bg-surface-2 p-4 font-mono text-xs">
            {source?.text}
          </pre>
        </DialogContent>
      </Dialog>
      <Dialog
        open={test}
        onOpenChange={(open) => {
          if (!busy) setTest(open);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-auto">
          <DialogTitle>Test {detail?.name}</DialogTitle>
          <DialogDescription>
            This real creator test uses the declared service permissions and may
            change project records. Member/RLS behavior should also be checked
            through the app.
          </DialogDescription>
          <Scopes
            title="Test permissions"
            scopes={activeVersion?.serviceScopes || []}
          />
          <label className="block space-y-2 text-sm">
            JSON input
            <textarea
              aria-label="Function test JSON input"
              className={`${field} min-h-28 w-full font-mono`}
              value={testInput}
              disabled={busy}
              onChange={(event) => setTestInput(event.target.value)}
              maxLength={65536}
            />
          </label>
          {error && (
            <p role="alert" className="text-sm text-danger-text">
              {error}
            </p>
          )}
          <Button
            loading={busy}
            disabled={busy||!detail?.activeVersion}
            onClick={() =>
              void run(async () => {
                const input = JSON.parse(testInput),
                  epoch = context.current;
                const value = await apiClient.post(
                  `${base}/functions/${detail!.name}/test`,
                  {
                    id: operation(
                      testOperation,
                      `${detail!.name}:${detail!.activeVersion}:${JSON.stringify(input)}`,
                    ),
                    input,
                  },
                );
                if (context.current === epoch) {
                  setTestResult(value);
                  testOperation.current = null;
                }
              })
            }
          >
            Run real test
          </Button>
          {testResult !== undefined && (
            <pre className="max-h-60 overflow-auto rounded bg-surface-2 p-3 text-xs">
              {JSON.stringify(testResult, null, 2)}
            </pre>
          )}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        loading={busy}
        open={Boolean(rollback)}
        onOpenChange={(open) => {
          if (!busy && !open) setRollback(null);
        }}
        title="Activate this function version?"
        description={`This switches code and declared permissions to version ${rollback?.id}. Authentication: ${rollback?.auth}. Service grants: ${rollback?.serviceScopes.map((scope) => `${scope.table}: ${scope.actions.join(", ")}`).join("; ") || "none"}. Database records are preserved.`}
        confirmText="Activate version"
        onConfirm={() =>
          void run(async () => {
            const live = await mutate(`${base}/functions/${detail!.name}`, {
              version: rollback!.id,
              expectedRevision: detail!.revision,
            });
            if (live) setRollback(null);
          })
        }
      />
      <ConfirmDialog
        loading={busy}
        open={runNow}
        onOpenChange={(open) => {
          if (!busy) setRunNow(open);
        }}
        title="Queue this job now?"
        description="This creates a new manual occurrence using the current input and function version, including when the schedule is disabled. Its declared service permissions may change records."
        confirmText="Queue run"
        onConfirm={() =>
          void run(async () => {
            const epoch = context.current;
            await apiClient.post(`${base}/jobs/${detail!.id}/run`, {
              id: operation(
                manualOperation,
                `${detail!.id}:${detail!.revision}`,
              ),
            });
            if (context.current === epoch) {
              setRunNow(false);
              manualOperation.current = null;
              setNotice("Run queued. Refresh to follow its progress.");
            }
          })
        }
      />
      <ConfirmDialog
        loading={busy}
        open={remove}
        onOpenChange={(open) => {
          if (!busy) setRemove(open);
        }}
        title="Remove this job?"
        description="This stops future scheduling and skips queued work. A running invocation can already have committed effects; its history is retained."
        confirmText="Remove job"
        onConfirm={() =>
          void run(async () => {
            const epoch = context.current;
            await apiClient.delete(
              `${base}/jobs/${detail!.id}?revision=${detail!.revision}`,
            );
            if (context.current === epoch) {
              setRemove(false);
              setSelected(null);
              setDetail(null);
            }
          })
        }
      />
    </section>
  );
}
function Scopes({ title, scopes }: { title: string; scopes: Scope[] }) {
  return (
    <section className="space-y-2 rounded-lg border border-line p-4">
      <h4 className="text-sm font-medium">{title}</h4>
      {scopes.length ? (
        <ul className="space-y-2 text-xs">
          {scopes.map((scope) => (
            <li key={scope.table}>
              <code>{scope.table}</code> · {scope.actions.join(", ")}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-fg-muted">No data permissions granted.</p>
      )}
    </section>
  );
}
function InvocationChart({
  series,
}: {
  series: Array<{ at: string; count: number; errors: number }>;
}) {
  const max = Math.max(1, ...series.map((bucket) => bucket.count));
  return (
    <figure className="rounded-lg border border-line p-4">
      <figcaption className="mb-4 text-xs text-fg-muted">
        Invocations by hour · UTC · zero-traffic hours included
      </figcaption>
      <div
        className="flex h-32 items-end gap-px"
        role="img"
        aria-label={`Hourly invocation counts, ${series.reduce((total, bucket) => total + bucket.count, 0)} total`}
      >
        {series.map((bucket) => (
          <div
            key={bucket.at}
            title={`${date(bucket.at)} · ${bucket.count} invocations · ${bucket.errors} errors`}
            className="group relative flex h-full min-w-0 flex-1 items-end"
          >
            <div
              className={`w-full ${bucket.errors ? "bg-danger-text" : "bg-brand"}`}
              style={{
                height: bucket.count
                  ? `${Math.max(2, (bucket.count / max) * 100)}%`
                  : "1px",
              }}
            />
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-[10px] text-fg-muted">
        <time>{date(series[0]?.at)}</time>
        <time>{date(series.at(-1)?.at)}</time>
      </div>
      <details className="mt-3 text-xs">
        <summary>Hourly counts</summary>
        <div className="mt-2 max-h-40 overflow-auto">
          {series.map((bucket) => (
            <p key={bucket.at}>
              {date(bucket.at)} · {bucket.count} invocations · {bucket.errors}{" "}
              errors
            </p>
          ))}
        </div>
      </details>
    </figure>
  );
}
