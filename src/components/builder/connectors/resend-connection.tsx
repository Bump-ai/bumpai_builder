"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SiResend } from "react-icons/si";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { apiClient } from "@/lib/api/client";
import { ConnectionAudience } from './connection-audience';
import { resendBase, resendChanged, type ResendConnection, type ResendState } from "@/lib/builder/resend";

const docs = "https://resend.com/docs";
const field = "mt-1 block w-full rounded-lg border border-line bg-surface-1 px-3 py-2 text-sm";
const section = "space-y-3 rounded-xl border border-line bg-surface-2 p-4";
const summary = "cursor-pointer text-sm font-semibold marker:text-fg-muted";
export const ResendIcon = () => (
  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-black text-white">
    <SiResend aria-hidden />
  </span>
);
type Props = {
  workspaceId?: string;
  projectId?: string;
  create?: boolean;
  initialAccountId?: string;
  direct?: Window | null;
  onConnected?: (id: string) => Promise<void>;
  onClose?: () => void;
};
type View = "overview" | "new" | "manage";
export function ResendConnection({ workspaceId, projectId, create, initialAccountId, direct, onConnected, onClose }: Props) {
  const base = resendBase(projectId || workspaceId!, !!projectId);
  const [state, setState] = useState<ResendState>();
  const [view, setView] = useState<View>(create ? "new" : "overview");
  const [selectedProjects, setSelectedProjects] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [name, setName] = useState("");
  const [method, setMethod] = useState<"key" | "oauth">("oauth");
  const [scope, setScope] = useState("full_access");
  const [scopeSearch, setScopeSearch] = useState("");
  const [overviewPopup, setOverviewPopup] = useState<Window | null>(null);
  const authWindow = direct || overviewPopup;
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [sharing, setSharing] = useState<"private" | "people" | "workspace">("private");
  const [people, setPeople] = useState<string[]>([]);
  const [filter, setFilter] = useState("All");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editKey, setEditKey] = useState(false);
  const popup = useRef<Window | null>(null);
  const cancelPopup = useRef<() => void>(undefined);
  const active = useRef(true);
  const directStarted = useRef(false);
  const account = state?.connections.find((item) => item.id === selectedId);
  const manageableProjects = account?.projects.filter((p) => p.canUnlink) || [];
  const load = useCallback(async () => {
    const result = await apiClient.get<ResendState>(base);
    if (active.current) setState(result);
    return result;
  }, [base]);
  useEffect(() => {
    active.current = true;
    void load().then(
      (value) => {
        if (!active.current) return;
        const initial = value.connections.find(item => item.id === initialAccountId);
        if (initial) open(initial);
        else setName(value.defaultName);
      },
      (reason) => setError(reason.message),
    );
    return () => {
      active.current = false;
      cancelPopup.current?.();
      popup.current?.close();
    };
  }, [load, initialAccountId]);
  function open(item?: ResendConnection) {
    setView(item ? "manage" : "new");
    setSelectedId(item?.id || "");
    setSelectedProjects([]);
    setName(item?.name || state?.defaultName || "");
    setScopeSearch("");
    setOverviewPopup(null);
    directStarted.current = false;
    setMethod(item?.method || "oauth");
    setScope(item?.scope || "full_access");
    setEditKey(false);
    setSharing(item?.sharing || "private");
    setPeople(item?.sharedWith || []);
    setKey("");
    setShow(false);
    setError("");
  }
  async function refresh() {
    await load();
    window.dispatchEvent(new Event(resendChanged));
  }
  async function complete(id: string) {
    if (onConnected) {
      await onConnected(id);
      return;
    }
    if (projectId && state?.canLink) await apiClient.put(base + "/link", { id });
    const next = await load();
    window.dispatchEvent(new Event(resendChanged));
    const item = next.connections.find((item) => item.id === id);
    if (item) open(item);
  }
  async function act(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (reason) {
      if (active.current)
        setError(reason instanceof Error ? reason.message : "The request failed. Try again.");
    } finally {
      if (active.current) setBusy(false);
    }
  }
  async function save() {
    const isNew = view === "new";
    if (isNew && state?.canCreate === false) { setError("Your workspace restricts new Resend connections."); return; }
    const win =
      isNew && method === "oauth"
        ? authWindow && !authWindow.closed
          ? authWindow
          : window.open("about:blank", "_blank", "popup,width=620,height=760")
        : null;
    if (isNew && method === "oauth" && !win) {
      setError("Allow pop-ups and click Connect again.");
      return;
    }
    popup.current = win;
    await act(async () => {
      const details = {
        name,
        shareWorkspace: sharing === "workspace",
        sharedWith: sharing === "people" ? people : [],
      };
      if (!isNew) {
        if (editKey) await apiClient.post(base + "/" + selectedId + "/key", { key });
        setKey("");
        setEditKey(false);
        setShow(false);
        await apiClient.patch(base + "/" + selectedId, details);
        await refresh();
        return;
      }
      try {
        const result = await apiClient.post<{ id?: string; url?: string; resultId?: string }>(base, {
          ...details,
          method,
          scope,
          ...(method === "key" ? { key } : {}),
        });
        setKey("");
        setShow(false);
        if (result.id) {
          await complete(result.id);
          return;
        }
        if (!win || !result.url || new URL(result.url).origin !== "https://api.resend.com" || (result.resultId !== undefined && !/^[a-f0-9]{64}$/.test(result.resultId)))
          throw new Error("Resend did not return an authorization window.");
        const id = await new Promise<string>((resolve, reject) => {
          const channel = result.resultId && typeof BroadcastChannel === "function" ? new BroadcastChannel("bump:resend:" + result.resultId) : null;
          const cleanup = () => {
            channel?.close();
            window.removeEventListener("message", receive);
            window.clearInterval(timer);
            cancelPopup.current = undefined;
          };
          const finish = (data: { type?: string; id?: string } | null) => {
            if (data?.type !== "bump:resend-oauth") return;
            cleanup();
            if (typeof data.id === "string" && /^[a-f0-9]{24}$/.test(data.id)) resolve(data.id);
            else reject(new Error("Resend authorization was canceled or expired."));
          };
          if (channel) channel.onmessage = event => finish(event.data);
          const receive = (e: MessageEvent) => {
            if (
              e.source !== win ||
              e.origin !== window.location.origin ||
              e.data?.type !== "bump:resend-oauth"
            )
              return;
            finish(e.data);
          };
          const deadline = Date.now() + 600000;
          const timer = window.setInterval(() => {
            if ((!channel && win.closed) || Date.now() > deadline) {
              cleanup();
              reject(new Error("Resend authorization closed or expired. Connect again."));
            }
          }, 600);
          cancelPopup.current = () => {
            cleanup();
            reject(new Error("Connection closed."));
          };
          window.addEventListener("message", receive);
          if (channel) win.opener = null;
          win.location.replace(result.url!);
        });
        await complete(id);
      } finally {
        win?.close();
        popup.current = null;
      }
    });
  }
  useEffect(() => {
    if (authWindow && view === "new" && state && name && !directStarted.current) {
      directStarted.current = true;
      void save();
    }
  }, [authWindow, view, state, name]);
  const canEdit = view === "new" ? !!state && state.canCreate !== false : !!account?.mine;
  const heading =
    view === "overview"
      ? "Resend"
      : view === "new"
        ? "New Resend connection"
        : account?.name || "Resend connection";
  const connections = state?.connections || [];
  return (
    <section aria-label="Resend connector" className="mx-auto w-full max-w-3xl space-y-4 py-3 text-sm">
      {view !== "overview" && (
        <button
          className="text-xs text-fg-muted hover:underline"
          onClick={() => {
            setKey("");
            if (onClose) onClose();
            else setView("overview");
          }}
        >
          ← Resend
        </button>
      )}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-2 p-3">
        <ResendIcon />
        <div className="flex-1">
          <h3 className="text-xl font-semibold">{heading}</h3>
          <p className="text-xs text-fg-muted">
            {view === "new"
              ? "Enter your account details to connect"
              : !state
                ? "Loading…"
                : account?.reconnect && view === "manage"
                  ? "Reconnect required"
                  : connections.length
                    ? "Connected"
                    : "Not connected"}
          </p>
        </div>
        {view !== "overview" && (
          <a className="text-xs hover:underline" href={docs} target="_blank" rel="noreferrer">
            Docs ↗
          </a>
        )}
        {view === "overview" && state && (
          <>
            <Button
              size="sm"
              title={state.canCreate === false ? "Your workspace restricts new Resend connections." : undefined}
              disabled={state.canCreate === false}
              onClick={() => {
                open();
                if (connections.length)
                  setOverviewPopup(window.open("about:blank", "_blank", "popup,width=620,height=760"));
              }}
            >
              Connect
            </Button>
            <details className="relative">
              <summary aria-label="More options" className="cursor-pointer list-none px-2 text-xl">
                ⋯
              </summary>
              <div className="absolute right-0 z-10 w-52 rounded-lg border border-line bg-surface-1 p-3 shadow-lg">
                <p>App connector</p>
                <button disabled={state.canCreate === false} className="my-2 block underline disabled:opacity-50" onClick={() => open()}>
                  Configure connection
                </button>
                <a
                  className="underline"
                  aria-disabled={!state.canAdminister}
                  href={state.canAdminister ? "/settings/connectors?admin=resend&workspace=" + encodeURIComponent(state.workspaceId || workspaceId || "") : undefined}
                >
                  Manage connector
                </a>
              </div>
            </details>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="text-danger-text">
          {error}
        </p>
      )}
      {view === "overview" ? (
        <>
          <p>Send transactional and marketing emails from your application through Resend.</p>
          {state && !connections.length && (
            <div className="rounded-xl border border-line p-8 text-center">
              <strong>No connections yet</strong>
              <p className="text-fg-muted">Connect Resend to use it in your projects.</p>
            </div>
          )}
          {!!connections.length && (
            <section>
              <h4 className="font-semibold">Connections</h4>
              <div className="my-3 flex gap-2">
                {["Created by me", "Shared with me", "All"].map((label) => (
                  <Button
                    size="sm"
                    variant={filter === label ? "secondary" : "ghost"}
                    key={label}
                    onClick={() => setFilter(label)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <table className="w-full text-left">
                <thead className="text-xs text-fg-muted">
                  <tr>
                    {["Name", "Visibility", "Type", "Projects"].map((s) => (
                      <th className="pb-2" key={s}>
                        {s}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {connections
                    .filter((c) => filter === "All" || (filter === "Created by me") === c.mine)
                    .map((c) => (
                      <tr key={c.id} className="border-t border-line">
                        <td className="py-2">
                          <button className="font-semibold hover:underline" onClick={() => open(c)}>
                            {c.name}
                          </button>
                          <p className="text-xs text-fg-muted">
                            Owner: {c.owner}
                            {c.mine && " (you)"}
                          </p>
                        </td>
                        <td>{c.sharing === "private" ? "Private" : "Shared"}</td>
                        <td>App</td>
                        <td>{c.projects.length}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </section>
          )}
          <footer className="flex gap-5 border-t border-line pt-4 text-xs text-fg-muted">
            <span>Created by Bump AI</span>
            <a href={docs} target="_blank" rel="noreferrer">
              Docs ↗
            </a>
            <a href="https://resend.com/legal/terms-of-service" target="_blank" rel="noreferrer">
              Terms ↗
            </a>
          </footer>
        </>
      ) : (
        state && (
          <>
            <div className={section}>
              <p className="font-semibold">App connector</p>
              <p className="text-fg-muted">
                Server functions in linked projects can send email through this connection.
              </p>
              {account && view === "manage" && (
                <p className="text-xs text-fg-muted">
                  Created by {account.owner}
                  {account.mine && " (you)"} · {account.sharing === "private" ? "Private" : "Shared"}
                </p>
              )}
            </div>
            <fieldset disabled={!canEdit || busy} className="min-w-0 space-y-3">
              <details className={section}>
                <summary className={summary}>
                  Details <span className="ml-3 font-normal text-fg-muted">{name}</span>
                </summary>
                <label>
                  Connection name
                  <input
                    className={field}
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
              </details>
              <details className={section}>
                <summary className={summary}>
                  Configure connection{" "}
                  <span className="ml-3 font-normal text-fg-muted">
                    {method === "key" ? "Use your own credentials" : "Connect with Resend"}
                  </span>
                </summary>
                {view === "new" && (
                  <fieldset className="grid gap-2 sm:grid-cols-2">
                    <legend className="sr-only">Authentication method</legend>
                    {(["oauth", "key"] as const).map((m) => {
                      const label = m === "oauth" ? "Connect with Resend" : "Use your own credentials";
                      return (
                        <label
                          className="flex cursor-pointer items-start gap-2 rounded-lg border border-line p-3 has-checked:border-brand"
                          key={m}
                        >
                          <input
                            type="radio"
                            name="resend-method"
                            aria-label={label}
                            checked={method === m}
                            onChange={() => {
                              setMethod(m);
                              setKey("");
                            }}
                          />
                          <span className="font-medium">
                            {label}
                            <small className="mt-1 block font-normal text-fg-muted">
                              {m === "oauth"
                                ? "Connect with your Resend account in one click."
                                : "Connect with your own Resend API key."}
                            </small>
                          </span>
                        </label>
                      );
                    })}
                  </fieldset>
                )}
                {method === "key" ? (
                  <div>
                    <div className="flex justify-between">
                      <label htmlFor="resend-api-key">API Key</label>
                      <a
                        className="underline"
                        href="https://resend.com/api-keys"
                        target="_blank"
                        rel="noreferrer"
                      >
                        Get value ↗
                      </a>
                    </div>
                    {view === "manage" && !editKey ? (
                      <div className="flex items-center gap-3">
                        <span>••••••••</span>
                        <Button size="sm" variant="ghost" onClick={() => setEditKey(true)}>
                          Edit
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <input
                          id="resend-api-key"
                          type={show ? "text" : "password"}
                          autoComplete="off"
                          spellCheck={false}
                          className={field}
                          value={key}
                          onChange={(e) => setKey(e.target.value)}
                        />
                        <Button variant="ghost" size="sm" onClick={() => setShow(!show)}>
                          {show ? "Hide" : "Show"} secret
                        </Button>
                      </div>
                    )}
                  </div>
                ) : (
                  <fieldset disabled={view !== "new"}>
                    <legend className="font-semibold">Scopes</legend>
                    <input
                      type="search"
                      aria-label="Search scopes"
                      placeholder="Search scopes"
                      value={scopeSearch}
                      onChange={(e) => setScopeSearch(e.target.value)}
                      className={field}
                    />
                    {[
                      [
                        "full_access",
                        "Full access",
                        "Send email and manage domains, contacts, broadcasts and webhooks.",
                      ],
                      ["emails:send", "Sending access", "Send emails and broadcasts only."],
                    ]
                      .filter((row) => row.join(" ").toLowerCase().includes(scopeSearch.toLowerCase()))
                      .map(([s, label, hint]) => (
                        <label
                          key={s}
                          className="my-2 block cursor-pointer rounded-lg border border-line p-3"
                        >
                          <input
                            className="float-right"
                            type="radio"
                            name="resend-scope"
                            checked={scope === s}
                            onChange={() => setScope(s)}
                          />{" "}
                          {label}
                          <span className="mt-1 block text-xs text-fg-muted">
                            {hint} <code>{s}</code>
                          </span>
                        </label>
                      ))}
                  </fieldset>
                )}
              </details>
              <details className={section}>
                <summary className={summary}>
                  Sharing{" "}
                  <span className="ml-3 font-normal text-fg-muted">
                    {sharing === "private" ? "Private" : "Shared"}
                  </span>
                </summary>
                <ConnectionAudience sharing={sharing} people={people} members={state.members} onSharing={setSharing} onPeople={setPeople} disabled={!canEdit} />
              </details>
            </fieldset>
            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-3">
              {view === "new" && method === "oauth" && (
                <p className="mr-auto text-xs text-fg-muted">
                  A new window will open. Allow pop-ups to connect with Resend.
                </p>
              )}
              {busy && method === "oauth" && <Button size="sm" variant="ghost" onClick={() => cancelPopup.current?.()}>Cancel authorization</Button>}
              {canEdit && (
                <Button
                  size="sm"
                  disabled={
                    busy || !name.trim() || ((view === "new" || editKey) && method === "key" && !key.trim())
                  }
                  onClick={() => void save()}
                >
                  {busy ? "Working…" : view === "new" ? "Connect" : "Save changes"}
                </Button>
              )}
            </div>
            {view === "manage" && account && (
              <>
                <section className={section}>
                  <h4 className="font-semibold">Linked projects</h4>
                  {account.projects.length ? (
                    <table className="w-full text-left">
                      <thead>
                        <tr>
                          <th className="w-8">
                            <input
                              type="checkbox"
                              aria-label="Select all linked projects"
                              disabled={!manageableProjects.length || busy}
                              checked={
                                manageableProjects.length > 0 &&
                                manageableProjects.every((p) => selectedProjects.includes(p.id))
                              }
                              onChange={(e) =>
                                setSelectedProjects(
                                  e.target.checked ? manageableProjects.map((p) => p.id) : [],
                                )
                              }
                            />
                          </th>
                          <th className="py-2 text-xs text-fg-muted">Project name</th>
                          <th className="text-xs text-fg-muted">Created by</th>
                        </tr>
                      </thead>
                      <tbody>
                        {account.projects.map((p) => (
                          <tr key={p.id} className="border-t border-line">
                            <td>
                              <input
                                type="checkbox"
                                aria-label={"Select project " + p.name}
                                disabled={!p.canUnlink || busy}
                                checked={selectedProjects.includes(p.id)}
                                onChange={(e) =>
                                  setSelectedProjects(
                                    e.target.checked
                                      ? [...selectedProjects, p.id]
                                      : selectedProjects.filter((id) => id !== p.id),
                                  )
                                }
                              />
                            </td>
                            <td className="py-2">
                              <a
                                href={"/projects/" + encodeURIComponent(p.id) + "/builder"}
                                className="font-medium hover:underline"
                              >
                                {p.name} ↗
                              </a>
                              {p.id === projectId && (
                                <small className="ml-2 text-fg-muted">This project</small>
                              )}
                            </td>
                            <td>{p.creator}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <p className="text-fg-muted">No linked projects visible to you.</p>
                  )}
                  {selectedProjects.length > 0 && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          const results = await Promise.allSettled(
                            selectedProjects.map((id) =>
                              apiClient.put(resendBase(id, true) + "/link", {
                                id: null,
                                accountId: account.id,
                              }),
                            ),
                          );
                          const failed = selectedProjects.filter(
                            (_, index) => results[index].status === "rejected",
                          );
                          setSelectedProjects(failed);
                          await refresh();
                          if (failed.length)
                            throw new Error(
                              "Some projects could not be unlinked. Review your selection and try again.",
                            );
                        })
                      }
                    >
                      Unlink selected projects
                    </Button>
                  )}
                  {state.canLink && state.currentId !== account.id && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          if (onConnected) return onConnected(account.id);
                          await apiClient.put(base + "/link", {
                            id: account.id,
                          });
                          await refresh();
                        })
                      }
                    >
                      Link to this project
                    </Button>
                  )}
                </section>
                {account.mine && (
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmDelete(true)}>
                    Delete connection
                  </Button>
                )}
                <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
                  <DialogContent>
                    <DialogTitle>Delete this connection?</DialogTitle>
                    <DialogDescription>Linked projects will lose access to {account.name}.</DialogDescription>
                    <Button variant="outline" onClick={() => setConfirmDelete(false)}>
                      Cancel
                    </Button>
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await apiClient.delete(base + "/" + account.id);
                          setConfirmDelete(false);
                          setView("overview");
                          await refresh();
                        })
                      }
                    >
                      Delete
                    </Button>
                  </DialogContent>
                </Dialog>
              </>
            )}
          </>
        )
      )}
    </section>
  );
}
