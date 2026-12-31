"use client";

import * as React from "react";
import { AlertCircle, ArrowLeft, Check, ExternalLink, Mail, RefreshCw, ShieldCheck, Users, Unplug } from "lucide-react";
import type { SupabaseProjectState, SupabaseProjectsResponse } from "@/types/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { StatusDot } from "@/components/ui/status-dot";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  authorizeSupabase,
  connectSupabaseProject,
  disconnectSupabaseProject,
  ensureLocalSupabaseConnection,
  getSupabaseState,
  listSupabaseProjects,
  syncSupabaseRedirects,
  updateSupabaseAuthSettings,
} from "@/lib/api/supabase";
import { cn } from "@/lib/utils";
import { getBuilderAccessToken } from "@/lib/api/authenticated-fetch";
import { useBackendSetupPreference } from "@/hooks/use-backend-setup-preference";
import { BackendFeatureToggle } from "@/components/builder/backend-feature-toggle";
import { SupabaseUsers } from "./supabase-users";
import { AUTH_SETTING_FIELDS, AuthSettings, authSettingValues, type AuthSettingValues } from "./connected-auth-settings";

const AUTH_PROMPT = "Add or update email and password authentication using this app's connected Supabase project. Match the app's existing design. Include sign up, email confirmation guidance, sign in, sign out, forgotten password, password reset, invitation acceptance with password setup, protected routes, persistent sessions, and useful loading and error states. Use real Supabase authentication, not simulated accounts. Keep public pages accessible and protect the app's private pages.";
const pendingRequestKey = (projectId: string) => `bumpai_supabase_auth_request:${projectId}`;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Something went wrong. Please try again.";

type PanelView = "main" | "projects" | "disconnect";

interface SupabasePanelProps {
  projectId: string;
  active: boolean;
  returnStatus?: "connected" | "error" | null;
  generationDisabledReason?: string | null;
  onAddAuthentication: (prompt: string) => void;
}

/** The workspace keeps this panel mounted while Preview or Code is selected. */
export function SupabasePanel(props: SupabasePanelProps) {
  return <SupabasePanelContent key={props.projectId} {...props} />;
}

function SupabasePanelContent({
  projectId,
  active,
  returnStatus,
  generationDisabledReason,
  onAddAuthentication,
}: SupabasePanelProps) {
  const { enabled: setupEnabled, restored: preferenceRestored, setEnabled: setSetupEnabled } = useBackendSetupPreference(projectId, "auth");
  const [state, setState] = React.useState<SupabaseProjectState | null>(null);
  const [projects, setProjects] = React.useState<SupabaseProjectsResponse | null>(null);
  const [view, setView] = React.useState<PanelView>("main");
  const [loading, setLoading] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [search, setSearch] = React.useState("");
  const [organization, setOrganization] = React.useState("all");
  const [selectedProject, setSelectedProject] = React.useState("");
  const [managementTab, setManagementTab] = React.useState("overview");
  const [settingsDraft, setSettingsDraft] = React.useState<AuthSettingValues | null>(null);
  const titleId = React.useId();
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const focusHeadingRef = React.useRef(false);
  const mountedRef = React.useRef(false);
  const requestRef = React.useRef(0);
  const busyRef = React.useRef<string | null>(null);
  const stateRef = React.useRef<SupabaseProjectState | null>(null);
  const previousRef = React.useRef({ active: false, returnStatus, generationDisabledReason, setupEnabled });
  const previousSettingsRef = React.useRef<{ projectRef: string; values: AuthSettingValues } | null>(null);

  const changePanelView = React.useCallback((next: PanelView) => {
    focusHeadingRef.current = true;
    setView(next);
  }, []);

  React.useEffect(() => {
    if (active && focusHeadingRef.current) {
      headingRef.current?.focus();
      focusHeadingRef.current = false;
    }
  }, [active, view]);

  React.useEffect(() => {
    if (!state) return;
    if (!state.connection) {
      previousSettingsRef.current = null;
      setSettingsDraft(null);
      return;
    }
    if (!state.auth) return;
    const next = authSettingValues(state.auth);
    const previous = previousSettingsRef.current;
    previousSettingsRef.current = { projectRef: state.connection.projectRef, values: next };
    setSettingsDraft((current) => {
      if (!current || !previous || previous.projectRef !== state.connection?.projectRef) return next;
      // A status refresh updates clean fields while retaining unsaved edits.
      return Object.fromEntries(AUTH_SETTING_FIELDS.map(({ key }) => [key,
        current[key] === previous.values[key] ? next[key] : current[key],
      ])) as AuthSettingValues;
    });
  }, [state]);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; requestRef.current += 1; };
  }, []);

  React.useEffect(() => {
    if (!preferenceRestored) return;
    let pendingSetup = false;
    try { pendingSetup = Boolean(window.sessionStorage.getItem(pendingRequestKey(projectId))); } catch { /* The return URL still restores setup. */ }
    if (returnStatus || pendingSetup) setSetupEnabled(true);
  }, [projectId, returnStatus, preferenceRestored, setSetupEnabled]);

  const updateState = React.useCallback((next: SupabaseProjectState) => {
    if (!mountedRef.current) return;
    stateRef.current = next;
    setState(next);
  }, []);

  const loadState = React.useCallback(async (chooseProject = false) => {
    const request = ++requestRef.current;
    setLoading(true);
    try {
      const current = await getSupabaseState(projectId);
      if (!mountedRef.current || requestRef.current !== request) return;
      const showSetup = setupEnabled || current.appAuth?.status !== "not_installed";
      const next = showSetup ? await ensureLocalSupabaseConnection(projectId, current) : current;
      if (!mountedRef.current || requestRef.current !== request) return;
      updateState(next);
      if (showSetup && chooseProject && next.accountConnected && next.canManage && !next.connection && next.status !== "reauthorize") {
        const available = await listSupabaseProjects(projectId);
        if (!mountedRef.current || requestRef.current !== request) return;
        setProjects(available);
        changePanelView("projects");
      }
    } catch (reason) {
      if (mountedRef.current && requestRef.current === request) setError(errorMessage(reason));
    } finally {
      if (mountedRef.current && requestRef.current === request) setLoading(false);
    }
  }, [projectId, setupEnabled, updateState, changePanelView]);

  React.useEffect(() => {
    if (!preferenceRestored) return;
    const previous = previousRef.current;
    previousRef.current = { active, returnStatus, generationDisabledReason, setupEnabled };
    const activated = active && !previous.active;
    const returned = active && returnStatus !== previous.returnStatus ? returnStatus : null;
    const buildFinished = active && previous.generationDisabledReason && !generationDisabledReason;
    const setupStarted = setupEnabled && !previous.setupEnabled;
    if (!active || (!activated && !returned && !buildFinished && !setupStarted && stateRef.current) || busyRef.current) return;
    if (returnStatus === "error" && (activated || returned)) {
      setError("Supabase authorization was not completed. Connect again to continue.");
    }
    // Refresh in place: changing workspace tabs must not reset drafts, selection,
    // pending operations, or the current Authentication subview.
    void loadState(!stateRef.current || returned === "connected" || setupStarted);
  }, [active, returnStatus, generationDisabledReason, preferenceRestored, setupEnabled, loadState]);

  const changeSetupEnabled = (checked: boolean) => {
    setSetupEnabled(checked);
    if (!checked) {
      // Cancel reads and queued setup intent without disconnecting the shared
      // database or changing a previously built app.
      requestRef.current += 1;
      setLoading(false);
      setError(null);
      try { window.sessionStorage.removeItem(pendingRequestKey(projectId)); } catch { /* The in-memory choice still applies. */ }
    }
  };

  const run = async (name: string, action: () => Promise<void>) => {
    if (busyRef.current) return false;
    busyRef.current = name;
    // A read started before this operation must not replace its newer result.
    requestRef.current += 1;
    setLoading(false);
    setBusy(name);
    setError(null);
    try {
      await action();
      return mountedRef.current;
    } catch (reason) {
      if (mountedRef.current) setError(errorMessage(reason));
      return false;
    } finally {
      busyRef.current = null;
      if (mountedRef.current) setBusy(null);
    }
  };

  const refresh = () => run("refresh", async () => {
    const current = await getSupabaseState(projectId);
    const showSetup = setupEnabled || current.appAuth?.status !== "not_installed";
    const next = showSetup ? await ensureLocalSupabaseConnection(projectId, current) : current;
    updateState(next);
    if (showSetup && next.accountConnected && next.canManage && !next.connection && next.status !== "reauthorize") {
      changePanelView("projects");
      setProjects(await listSupabaseProjects(projectId));
    }
  });

  const authorize = () => run("authorize", async () => {
    if (!state?.canAuthorizeAccount) throw new Error("Ask a workspace owner or admin to connect the Supabase account.");
    const { authorizationUrl } = await authorizeSupabase(projectId);
    if (new URL(authorizationUrl).protocol !== "https:") throw new Error("Supabase returned an invalid authorization address.");
    try { window.sessionStorage.setItem(pendingRequestKey(projectId), AUTH_PROMPT); } catch { /* Storage can be unavailable in private browsing. */ }
    window.location.assign(authorizationUrl);
  });

  const chooseProjects = () => run("projects", async () => {
    setProjects(await listSupabaseProjects(projectId));
    setSelectedProject("");
    changePanelView("projects");
  });

  const addAuthentication = () => {
    if (generationDisabledReason || state?.status !== "connected" || !state.connection) return;
    let prompt = AUTH_PROMPT;
    try {
      prompt = window.sessionStorage.getItem(pendingRequestKey(projectId)) || AUTH_PROMPT;
      window.sessionStorage.removeItem(pendingRequestKey(projectId));
    } catch { /* The standard request is still available without browser storage. */ }
    onAddAuthentication(prompt);
  };

  const testAppSignIn = () => {
    if (!state?.previewUrl || busy) return;
    // Open synchronously so browsers preserve the user's new-tab gesture. The
    // preview exchanges this transient Bump token for its own access cookie.
    const previewWindow = window.open("about:blank", "_blank");
    if (!previewWindow) {
      setError("Allow pop-ups for Bump to test your app in a new tab.");
      return;
    }
    previewWindow.opener = null;
    void run("test", async () => {
      try {
        const url = new URL(state.previewUrl!);
        if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("The app preview address is invalid.");
        url.searchParams.set("token", await getBuilderAccessToken());
        url.searchParams.set("bump_auth_test", "1");
        previewWindow.location.replace(url.toString());
      } catch (reason) {
        previewWindow.close();
        throw reason;
      }
    });
  };

  const filteredProjects = projects?.projects.filter((project) =>
    (organization === "all" || project.organizationId === organization) &&
    `${project.name} ${project.organizationName} ${project.id}`.toLowerCase().includes(search.toLowerCase()),
  ) ?? [];
  const connection = state?.connection;
  const isLocalConnection = connection?.projectRef === "local";
  const isConnected = Boolean(connection && state?.status === "connected");
  const installationStatus = state?.appAuth?.status ?? "unknown";
  const isInstalled = installationStatus === "installed";
  const canToggleSetup = installationStatus === "not_installed";
  const showSetup = preferenceRestored && Boolean(state) && (!canToggleSetup || setupEnabled);
  const title = !showSetup ? "Authentication" : view === "projects" ? "Choose a Supabase project" : view === "disconnect" ? "Disconnect Supabase?" : "Authentication";

  return (
    <section aria-labelledby={titleId} hidden={!active} className={cn("@container/auth h-full min-h-0 min-w-0 flex-col bg-canvas", active ? "flex" : "hidden")}>
        <header className="flex-none border-b border-line px-4 py-5 @md/auth:px-6">
          <div className="flex items-center gap-2">
            {showSetup && view !== "main" && (
              <Button variant="ghost" size="icon-sm" aria-label="Back to authentication" disabled={Boolean(busy)} onClick={() => changePanelView("main")} className="-ml-2">
                <ArrowLeft />
              </Button>
            )}
            <h2 ref={headingRef} id={titleId} tabIndex={-1} className="text-lg font-semibold tracking-tight text-fg outline-none">{title}</h2>
          </div>
          <p className="mt-1 text-sm text-fg-muted">Set up sign-in and manage your app&apos;s users.</p>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 @md/auth:px-6 @md/auth:py-6">
          <div className="mx-auto w-full max-w-6xl">
          {preferenceRestored && canToggleSetup && <div className={cn(showSetup && "mb-6")}>
            <BackendFeatureToggle
              title="User sign-in"
              description={setupEnabled ? "Finish setup below to enable sign-in in your app." : "Let people create an account and sign in to your app."}
              checked={setupEnabled}
              onCheckedChange={changeSetupEnabled}
              disabled={Boolean(busy) || Boolean(generationDisabledReason)}
              busy={loading && setupEnabled}
            />
          </div>}
          {error && (
            <div role="alert" className="mb-4 flex items-start gap-2 rounded-md border border-line bg-surface-3 p-3 text-sm text-danger-text">
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 flex-1">{error}</span>
              <Button variant="ghost" size="sm" onClick={() => void refresh()} disabled={Boolean(busy)}>Retry</Button>
            </div>
          )}

          {!preferenceRestored || loading && !state ? (
            <div role="status" className="flex items-center justify-center gap-2 py-12 text-sm text-fg-muted"><Spinner /> Checking sign-in setup…</div>
          ) : !showSetup ? null : view === "disconnect" && connection ? (
            <div className="max-w-2xl space-y-5 rounded-lg border border-line bg-surface-1 p-5 @md/auth:p-6">
              <p className="text-sm leading-relaxed text-fg-muted">Bump will stop using <span className="font-medium text-fg">{connection.projectName}</span> for future builds. This does not delete your Supabase project or its users. Already published apps can continue using their existing connection until you update and publish them again.</p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => changePanelView("main")} disabled={Boolean(busy)}>Cancel</Button>
                <Button variant="destructive" loading={busy === "disconnect"} disabled={Boolean(busy)} onClick={() => void run("disconnect", async () => {
                  updateState(await disconnectSupabaseProject(projectId));
                  changePanelView("main");
                })}>Disconnect</Button>
              </div>
            </div>
          ) : view === "projects" && state?.canManage ? (
            <div className="flex max-w-4xl flex-col gap-5">
              <p className="text-sm leading-relaxed text-fg-muted">Choose the Supabase project that will manage your app&apos;s users. Existing users and settings stay in Supabase.</p>
              {projects && projects.organizations.length > 1 && (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="supabase-organization">Organization</Label>
                  <Select value={organization} onValueChange={(value) => { setOrganization(value); setSelectedProject(""); }}>
                    <SelectTrigger id="supabase-organization"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All organizations</SelectItem>
                      {projects.organizations.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <Input aria-label="Search Supabase projects" placeholder="Search projects…" value={search} onChange={(event) => setSearch(event.target.value)} />
              <div role="radiogroup" aria-label="Supabase projects" className="grid gap-3 @[38rem]/auth:grid-cols-2">
                {filteredProjects.map((project) => (
                  <label key={project.id} className={cn("flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors hover:bg-surface-3", selectedProject === project.id ? "border-brand bg-surface-3" : "border-line")}>
                    <input type="radio" name="supabase-project" value={project.id} checked={selectedProject === project.id} onChange={() => setSelectedProject(project.id)} disabled={Boolean(busy)} className="mt-1 accent-brand" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-fg">{project.name}</span>
                      <span className="mt-0.5 block text-xs text-fg-muted">{project.organizationName} · {project.region}</span>
                      <span className="mt-1 block text-xs text-fg-subtle">{project.status.toLowerCase().replaceAll("_", " ")}</span>
                    </span>
                    {selectedProject === project.id && <Check className="mt-0.5 size-4 text-brand" />}
                  </label>
                ))}
                {projects && filteredProjects.length === 0 && <p className="py-6 text-center text-sm text-fg-muted">{projects.projects.length ? "No projects match your search." : "No Supabase projects were found. Create a project, then refresh this list."}</p>}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <ExternalButton href="https://supabase.com/dashboard/new" size="sm">Create a project</ExternalButton>
                <Button variant="ghost" size="sm" disabled={Boolean(busy)} loading={busy === "projects"} onClick={() => void chooseProjects()}><RefreshCw /> Refresh list</Button>
              </div>
              <Button disabled={!selectedProject || Boolean(busy)} loading={busy === "connect"} onClick={() => void run("connect", async () => {
                updateState(await connectSupabaseProject(projectId, selectedProject));
                changePanelView("main");
              })}>Connect project</Button>
              <p className="text-xs leading-relaxed text-fg-subtle">Your Supabase organization owns the project. Supabase usage and charges are managed separately.</p>
            </div>
          ) : state && (
            <div className="flex flex-col gap-4">
              {connection ? (
                <Tabs value={managementTab} onValueChange={setManagementTab} className="flex min-w-0 flex-col gap-5">
                  <TabsList aria-label="Authentication management" className="-mt-2">
                    <TabsTrigger value="overview">Overview</TabsTrigger>
                    <TabsTrigger value="settings">Settings</TabsTrigger>
                    <TabsTrigger value="users">Users</TabsTrigger>
                  </TabsList>
                  {state.status === "reauthorize" && <Notice>Supabase authorization has expired or was revoked. Reconnect to manage authentication and generate changes.</Notice>}
                  {state.status === "unavailable" && <Notice>Supabase could not be reached. Refresh to check the connection before adding authentication.</Notice>}

                  <TabsContent value="overview" className="grid items-start gap-5 @[44rem]/auth:grid-cols-[minmax(0,1.4fr)_minmax(15rem,1fr)]">
                    <div className="min-w-0 space-y-5">
                    <div className="rounded-lg border border-line bg-surface-1 p-5 @md/auth:p-6">
                      <div className="flex items-center gap-2 text-base font-semibold text-fg">
                        <ShieldCheck className="size-4 text-fg-muted" />
                        {isInstalled ? "Authentication is installed" : installationStatus === "needs_rebuild" ? "Update authentication for this connection" : installationStatus === "not_installed" ? "Add authentication to this app" : "Check authentication setup"}
                      </div>
                      <p className="mt-2 text-sm leading-relaxed text-fg-muted">
                        {isInstalled ? "Your latest app build includes sign-up, sign-in and account recovery. Manage how people access your app below." : installationStatus === "needs_rebuild" ? "Your app was built for a different Supabase connection. Update its authentication before testing or publishing." : installationStatus === "not_installed" ? "Supabase is connected. Add sign-in screens and protected pages to your existing app, in its current design." : "The authentication in your latest app build could not be checked. Refresh status to try again."}
                      </p>
                    </div>
                    {state.status === "reauthorize" && state.canManage ? (
                      <div className="flex flex-col gap-2">
                        <Button loading={busy === "authorize"} disabled={Boolean(busy) || !state.oauthConfigured || !state.canAuthorizeAccount} onClick={() => void authorize()}>Reconnect Supabase</Button>
                        {!state.canAuthorizeAccount && <p className="text-xs text-fg-muted">Ask a workspace owner or admin to reconnect the Supabase account.</p>}
                      </div>
                    ) : isInstalled ? (
                      <div className="flex flex-col gap-4 rounded-lg border border-line p-5 @md/auth:p-6">
                        <div className="space-y-2">
                          <Button disabled={!state.previewUrl || Boolean(busy)} loading={busy === "test"} onClick={testAppSignIn}>Test app sign-in <ExternalLink /></Button>
                          <p className="text-xs leading-relaxed text-fg-subtle">Opens your app in a new tab so you can test signing up, signing in and resetting a password.</p>
                        </div>
                        <div className="space-y-2 border-t border-line pt-4">
                          <Button variant="secondary" disabled={!isConnected || Boolean(busy) || Boolean(generationDisabledReason) || !state.auth?.emailEnabled} onClick={addAuthentication}><ShieldCheck /> Update authentication</Button>
                          <p className="text-xs leading-relaxed text-fg-subtle">Refresh your app&apos;s sign-in and account flows using your selected model and workspace credits. Publish afterward to update the live app.</p>
                        </div>
                        {generationDisabledReason && <p className="text-xs text-fg-muted">{generationDisabledReason}</p>}
                      </div>
                    ) : installationStatus === "unknown" ? (
                      <Button variant="secondary" onClick={() => void refresh()} disabled={Boolean(busy)} loading={busy === "refresh"}><RefreshCw /> Check latest build</Button>
                    ) : (
                      <div className="flex flex-col gap-2">
                        <Button disabled={!isConnected || Boolean(busy) || Boolean(generationDisabledReason) || !state.auth?.emailEnabled} onClick={addAuthentication}><ShieldCheck /> {installationStatus === "needs_rebuild" ? "Update authentication" : "Add authentication"}</Button>
                        <p className="text-xs leading-relaxed text-fg-subtle">Bump adds sign-up, sign-in, password recovery and protected pages using your selected model and workspace credits.</p>
                        {generationDisabledReason && <p className="text-xs text-fg-muted">{generationDisabledReason}</p>}
                      </div>
                    )}
                    {state.auth && !state.auth.emailEnabled && <Notice>Email sign-in is turned off in Supabase. Enable it in Settings so people can sign in.</Notice>}
                    {state.auth && !state.auth.emailDeliveryConfigured && <Notice>Email delivery needs setup before you invite users. Open Settings to configure confirmation and password recovery emails.</Notice>}
                    </div>
                    <div className="min-w-0 space-y-5">
                    <SetupSteps connected={isConnected} installed={isInstalled} />
                    <div className="flex items-start gap-3 rounded-lg border border-line p-4">
                      <StatusDot tone={isConnected ? "brand" : "muted"} className="mt-1.5" />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs text-fg-muted">{isConnected ? "Supabase connected" : "Supabase connection needs attention"}</p>
                        <p className="mt-0.5 truncate text-sm font-medium text-fg">{connection.projectName}</p>
                        <p className="mt-0.5 text-xs text-fg-subtle">{connection.organizationName}</p>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <Button variant="secondary" onClick={() => setManagementTab("settings")}><Mail /> Settings</Button>
                      <Button variant="secondary" onClick={() => setManagementTab("users")}><Users /> Users</Button>
                    </div>
                    </div>
                  </TabsContent>

                  <TabsContent value="settings" forceMount className="grid items-start gap-6 data-[state=inactive]:hidden @[44rem]/auth:grid-cols-[minmax(0,1.4fr)_minmax(15rem,1fr)]">
                    <div className="min-w-0 rounded-lg border border-line bg-surface-1 p-5 @md/auth:p-6">
                      <AuthSettings
                        state={state}
                        draft={settingsDraft ?? authSettingValues(state.auth)}
                        onDraftChange={(key, checked) => setSettingsDraft((current) => ({ ...authSettingValues(state.auth), ...current, [key]: checked }))}
                        disabled={Boolean(busy) || !isConnected}
                        saving={busy === "settings"}
                        onSave={(changes) => run("settings", async () => { updateState(await updateSupabaseAuthSettings(projectId, changes)); })}
                      />
                    </div>
                    <div className="min-w-0 space-y-5">
                    {state.auth && (
                      <>
                        <div className="rounded-lg border border-line p-4">
                          <p className="text-sm font-medium text-fg">Email delivery</p>
                          <p className="mt-1 text-xs leading-relaxed text-fg-muted">{isLocalConnection ? "Confirmation and recovery emails are captured in your local inbox." : state.auth.emailDeliveryManaged ? "Bump sends this app's confirmation and password recovery emails. Each one carries a verification link and a verification code. Configure SMTP in Supabase to send them yourself instead." : state.auth.emailDeliveryConfigured ? "Custom email delivery is configured in Supabase." : "Set up an email provider in Supabase so confirmation and password recovery emails reach your users."}</p>
                          <ExternalButton href={isLocalConnection ? connection.dashboardUrl : `${connection.dashboardUrl}/auth/smtp`} size="sm" className="mt-3">{isLocalConnection ? "Open local email inbox" : "Manage email delivery"}</ExternalButton>
                        </div>
                        <details className="rounded-md border border-line px-3 py-2.5">
                          <summary className="cursor-pointer text-sm font-medium text-fg">App callback URLs</summary>
                          <p className="mt-2 text-xs leading-relaxed text-fg-muted">Confirmation and recovery emails return users to these app addresses.</p>
                          <ul className="mt-2 flex flex-col gap-1">
                            {state.auth.redirectUrls.map((url) => <li key={url} className="break-all font-mono text-xs text-fg-muted">{url}</li>)}
                          </ul>
                          {state.auth.redirectUrls.length === 0 && <p className="mt-2 text-xs text-fg-muted">No callback URLs are configured.</p>}
                          {state.canManage && <Button variant="secondary" size="sm" className="mt-3" disabled={Boolean(busy) || !isConnected} loading={busy === "redirects"} onClick={() => void run("redirects", async () => { updateState(await syncSupabaseRedirects(projectId)); })}>Update app URLs</Button>}
                        </details>
                      </>
                    )}
                    {!isLocalConnection && <ExternalButton href={`${connection.dashboardUrl}/auth/providers`} size="sm">More settings in Supabase</ExternalButton>}
                    </div>
                  </TabsContent>

                  <TabsContent value="users" className="space-y-4">
                    <SupabaseUsers projectId={projectId} state={state} />
                    {!isLocalConnection && <ExternalButton href={`${connection.dashboardUrl}/auth/users`} size="sm">Open in Supabase</ExternalButton>}
                  </TabsContent>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
                    <Button variant="ghost" size="sm" onClick={() => void refresh()} disabled={Boolean(busy)} loading={busy === "refresh" || loading}><RefreshCw /> Refresh status</Button>
                    {state.canManage && <Button variant="ghost" size="sm" disabled={Boolean(busy)} onClick={() => changePanelView("disconnect")}><Unplug /> Disconnect</Button>}
                  </div>
                </Tabs>
              ) : (
                <div className="grid items-start gap-6 @[44rem]/auth:grid-cols-[minmax(0,1.4fr)_minmax(15rem,1fr)]">
                  <div className="flex min-w-0 flex-col gap-5 rounded-lg border border-line bg-surface-1 p-5 @md/auth:p-6">
                  <div className="flex flex-col items-start gap-4">
                    <span className="grid size-12 place-items-center rounded-xl border border-line bg-surface-1 text-fg-muted"><ShieldCheck className="size-6" /></span>
                    <div className="flex flex-col gap-1.5">
                      <h3 className="text-xl font-semibold tracking-tight text-fg">Let people sign in to your app</h3>
                      <p className="text-sm leading-relaxed text-fg-muted">Connect Supabase, then ask Bump to add secure sign-up, sign-in and password recovery in your app&apos;s style.</p>
                    </div>
                  </div>
                  {state.canManage ? (
                    <>
                      {state.status === "unavailable" && <Notice>Supabase connection status could not be checked. Refresh to try again.<Button variant="secondary" size="sm" className="self-start" disabled={Boolean(busy)} loading={busy === "refresh"} onClick={() => void refresh()}><RefreshCw /> Refresh status</Button></Notice>}
                      {state.accountConnected && state.status !== "reauthorize" ? <Button disabled={Boolean(busy) || state.status === "unavailable"} loading={busy === "projects"} onClick={() => void chooseProjects()}>Choose a Supabase project</Button> : <Button disabled={Boolean(busy) || state.status === "unavailable" || !state.oauthConfigured || !state.canAuthorizeAccount} loading={busy === "authorize"} onClick={() => void authorize()}>{state.status === "reauthorize" ? "Reconnect Supabase" : "Connect Supabase"}</Button>}
                      {(!state.accountConnected || state.status === "reauthorize") && !state.canAuthorizeAccount && <p className="text-xs text-fg-muted">Ask a workspace owner or admin to connect the Supabase account.</p>}
                      {!state.oauthConfigured && !state.accountConnected && state.status !== "unavailable" && <Notice>Supabase account connections are not configured for this Bump environment yet.</Notice>}
                      <p className="text-xs leading-relaxed text-fg-subtle">Choose a project you own in Supabase. Your app&apos;s users stay in your Supabase account, with usage and charges managed separately.</p>
                    </>
                  ) : <Notice>Ask a project owner or workspace admin to connect Supabase. Once connected, editors can add authentication through Bump.</Notice>}
                  </div>
                  <SetupSteps connected={false} installed={isInstalled} />
                </div>
              )}
            </div>
          )}
          </div>
        </div>
    </section>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col gap-2 rounded-md border border-line bg-surface-1 p-3 text-xs leading-relaxed text-fg-muted">{children}</div>;
}

function SetupSteps({ connected, installed }: { connected: boolean; installed: boolean }) {
  const steps = [
    { label: "Connect Supabase", description: "Choose where your app's accounts live.", complete: connected },
    { label: "Add authentication", description: "Build sign-in screens and protected pages.", complete: installed },
    { label: "Test and manage", description: "Try sign-in, manage settings and app users.", complete: false },
  ];
  const current = !connected ? 0 : !installed ? 1 : 2;
  return (
    <ol aria-label="Authentication setup" className="flex flex-col gap-3 rounded-lg border border-line p-4">
      {steps.map((step, index) => (
        <li key={step.label} aria-current={current === index ? "step" : undefined} className="flex items-start gap-3">
          <span aria-hidden className={cn("mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border text-xs font-medium", step.complete ? "border-brand bg-brand-soft text-brand-text" : current === index ? "border-line-strong bg-surface-3 text-fg" : "border-line text-fg-subtle")}>
            {step.complete ? <Check className="size-3.5" /> : index + 1}
          </span>
          <div>
            <p className="text-sm font-medium text-fg">{step.label}{step.complete && <span className="sr-only">, complete</span>}</p>
            <p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{step.description}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function ExternalButton({ href, children, size, className }: { href: string; children: React.ReactNode; size?: "sm"; className?: string }) {
  return <Button asChild variant="secondary" size={size} className={className}><a href={href} target="_blank" rel="noopener noreferrer">{children}<ExternalLink /></a></Button>;
}
