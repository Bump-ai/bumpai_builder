"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiClient } from "@/lib/api/client";
import { resendBase, resendChanged, type ResendActivityRow, type ResendState } from "@/lib/builder/resend";
import { ResendConnection, ResendIcon } from "./resend-connection";

const field = "rounded-lg border border-line bg-surface-1 px-3 py-2";
const card = "rounded-xl border border-line bg-surface-2 p-4";
const activityFilter = "w-auto bg-surface-1";

export function ProjectResend({ projectId, onCatalog }: { projectId: string; onCatalog: () => void }) {
  const [view, setView] = useState<"Connections" | "Activity">("Connections");
  const [managed, setManaged] = useState("");
  const [state, setState] = useState<ResendState>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const changed = () => setRevision(value => value + 1);
    window.addEventListener(resendChanged, changed);
    return () => window.removeEventListener(resendChanged, changed);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    apiClient.get<ResendState>(resendBase(projectId, true), { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setState(result); })
      .catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [projectId, revision]);
  const linked = state?.connections.find(c => c.id === state.currentId);
  if (managed) return <ResendConnection projectId={projectId} initialAccountId={managed} onClose={() => setManaged("")} />;
  return <section className="space-y-4 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      {(["Connections", "Activity"] as const).map(name => <Button key={name} size="sm" aria-pressed={name === view}
        variant={name === view ? "secondary" : "ghost"} onClick={() => setView(name)}>{name}</Button>)}
      <Button className="ml-auto" size="sm" variant="secondary" onClick={onCatalog}>All connectors</Button>
    </div>
    {view === "Activity" ? <Activity key={projectId} projectId={projectId} /> : <div className={card}>
      <h3 className="mb-3 font-semibold">Project connections</h3>
      {error ? <p role="alert">{error}</p> : !state ? <p>Loading connections…</p> : linked ? <>
        <button onClick={() => setManaged(linked.id)} className="flex w-full items-center gap-3 rounded-lg border border-line p-3 text-left">
          <ResendIcon /><span className="flex-1"><strong>{linked.name}</strong><br />Resend · App connector</span>
          <span>{linked.reconnect ? "Reconnect required · " : ""}{linked.sharing === "private" ? "Private" : linked.sharing === "workspace" ? "Workspace" : "Shared with people"}</span>
        </button>
        {linked.sharing === "private" && linked.mine && <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <span>Share this connection to let other workspace members use it in their projects.</span>
          <Button size="sm" variant="secondary" onClick={() => setManaged(linked.id)}>Manage sharing</Button>
        </div>}
      </> : <p>No Resend connection is available to you in this project.</p>}
    </div>}
  </section>;
}

function Activity({ projectId }: { projectId: string }) {
  const [source, setSource] = useState("All sources");
  const [outcome, setOutcome] = useState("All outcomes");
  const [query, setQuery] = useState("");
  const [days, setDays] = useState("1");
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ rows: ResendActivityRow[]; truncated: boolean }>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setResult(undefined);
    setError("");
    apiClient.get<NonNullable<typeof result>>(resendBase(projectId, true) + "/activity?days=" + days, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult(data); })
      .catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [projectId, days, refresh]);
  const rows = (result?.rows || []).filter(row =>
    (source === "All sources" || source === row.source) && (outcome === "All outcomes" || outcome === row.outcome) &&
    [row.operation, row.name, row.id].some(text => text.toLowerCase().includes(query.trim().toLowerCase())));
  const durations = rows.flatMap(row => row.duration === undefined ? [] : [row.duration]).sort((a, b) => a - b);
  const middle = Math.floor(durations.length / 2);
  const median = durations.length % 2 ? durations[middle] : (durations[middle - 1] + durations[middle]) / 2;
  return <div className={card + " space-y-3"}>
    <h3 className="font-semibold">Resend connector activity</h3>
    <div className="flex flex-wrap gap-2">
      <Select value={source} onValueChange={setSource}>
        <SelectTrigger aria-label="Source" className={activityFilter + " min-w-30"}><SelectValue /></SelectTrigger>
        <SelectContent align="start">
          <SelectItem value="All sources">All sources</SelectItem>
          <SelectItem value="Setup">Setup</SelectItem>
          <SelectItem value="Chat">Builder</SelectItem>
          <SelectItem value="App">App</SelectItem>
        </SelectContent>
      </Select>
      <Select value={outcome} onValueChange={setOutcome}>
        <SelectTrigger aria-label="Outcome" className={activityFilter + " min-w-33"}><SelectValue /></SelectTrigger>
        <SelectContent align="start">
          {["All outcomes", "Succeeded", "Failed", "Cancelled"].map(item => <SelectItem key={item} value={item}>{item}</SelectItem>)}
        </SelectContent>
      </Select>
      <Select value={days} onValueChange={setDays}>
        <SelectTrigger aria-label="Time range" className={activityFilter + " min-w-34"}><SelectValue /></SelectTrigger>
        <SelectContent align="start">
          <SelectItem value="1">Last 24 hours</SelectItem>
          <SelectItem value="7">Last 7 days</SelectItem>
          <SelectItem value="30">Last 30 days</SelectItem>
        </SelectContent>
      </Select>
      <Button variant="secondary" onClick={() => setRefresh(n => n + 1)}>Refresh</Button>
    </div>
    <input aria-label="Search request log" placeholder="Search request log" className={field + " w-full"} value={query} onChange={event => setQuery(event.target.value)} />
    {error ? <p role="alert">{error}</p> : !result ? <p>Loading activity…</p> : <>
      {result.truncated && <p>Showing the most recent 500 records in this time range.</p>}
      <dl className="grid grid-cols-3 gap-2 border-y border-line py-3">
        <div><dt>Requests</dt><dd>{rows.length}</dd></div>
        <div><dt>Success rate</dt><dd>{rows.length ? (100 * rows.filter(row => row.outcome === "Succeeded").length / rows.length).toFixed(1) + "%" : "—"}</dd></div>
        <div><dt>Median time</dt><dd>{durations.length ? Math.round(median) + " ms" : "—"}</dd></div>
      </dl>
      {rows.length ? rows.map(row => <details key={row.id} className="border-b border-line py-2">
        <summary className="cursor-pointer"><strong>{row.outcome}</strong> · {row.name} · {row.operation}</summary>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-fg-muted">
          <dt>Source</dt><dd>{row.source === "Chat" ? "Builder" : row.source}</dd><dt>Time</dt><dd>{new Date(row.at).toLocaleString()}</dd>
          {row.duration !== undefined && <><dt>Duration</dt><dd>{row.duration} ms</dd></>}
          <dt>Request ID</dt><dd className="break-all">{row.id}</dd><dt>Connection ID</dt><dd className="break-all">{row.accountId}</dd>
        </dl>
      </details>) : <p>No matching Resend requests.</p>}
    </>}
  </div>;
}
