"use client";
import * as React from "react";
import {
  ShieldCheck,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Clock,
} from "lucide-react";
import { apiClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import type {
  AppSecurityState,
  AppSecurityScan,
  SecurityRepairSelection,
} from "@/types/app-security";
import type { ApiKey } from "@/types";
import { ModelSelector, getModelLabel } from "../chat/model-selector";
import { UnifiedKeySelector } from "../chat/unified-key-selector";
import { ApiKeySettings } from "../chat/api-key-settings";
import {
  listApiKeys,
  addApiKey,
  removeApiKey,
  setDefaultApiKey,
} from "@/lib/api/api-keys";
import {
  resolveModelApiKeyId,
  providerForModelId,
  getModelAccessRequirement,
  getModelProviderLabel,
} from "@/lib/builder/model-access";
import {
  DEFAULT_MODEL_ID,
  normalizePlatformModelId,
} from "@/lib/builder/platform-models";
import {
  relativeScanTime,
  scanDuration,
} from "@/lib/builder/security-presentation";
import { SecurityFindings } from "./security-findings";
import { DependencyPanel } from "./dependency-panel";
type Props = {
  projectId: string;
  active: boolean;
  generationDisabledReason: string | null;
  onUpdateApp: (
    prompt: string,
    reviewer?: {
      model: string;
      selectedKeyId: string | null;
      securityRepairId?: string;
    },
  ) => void;
};
export function SecurityPanel(props: Props) {
  return <SecurityWorkspace key={props.projectId} {...props} />;
}
function SecurityWorkspace({
  projectId,
  active,
  generationDisabledReason,
  onUpdateApp,
}: Props) {
  const [state, setState] = React.useState<AppSecurityState | null>(null),
    [error, setError] = React.useState(""),
    [busy, setBusy] = React.useState(false),
    [selected, setSelected] = React.useState<string[]>([]),
    [repair, setRepair] = React.useState<SecurityRepairSelection | null>(null);
  const [now, setNow] = React.useState(Date.now);
  const repairRequestId = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 10000);
    return () => clearInterval(timer);
  }, [active]);
  const [configurationOpen, setConfigurationOpen] = React.useState(false),
    [model, setModel] = React.useState<string>(DEFAULT_MODEL_ID),
    [keys, setKeys] = React.useState<ApiKey[]>([]),
    [selectedKeyId, setSelectedKeyId] = React.useState<string | null>(null),
    [keySettingsOpen, setKeySettingsOpen] = React.useState(false),
    [keysLoading, setKeysLoading] = React.useState(false),
    [keysLoaded, setKeysLoaded] = React.useState(false),
    [preferencesLoaded, setPreferencesLoaded] = React.useState(false);
  const preferenceKey = `bumpai_security_reviewer:${projectId}`;
  React.useEffect(() => {
    try {
      const saved = JSON.parse(
        window.localStorage.getItem(preferenceKey) || "null",
      );
      if (saved && typeof saved.model === "string") {
        setModel(normalizePlatformModelId(saved.model));
        setSelectedKeyId(
          typeof saved.selectedKeyId === "string" ? saved.selectedKeyId : null,
        );
      }
    } catch {
      /* Storage is optional. */
    }
    setPreferencesLoaded(true);
  }, [preferenceKey]);
  React.useEffect(() => {
    if (
      !preferencesLoaded ||
      (getModelAccessRequirement(model).requiresUserKey && !keysLoaded)
    )
      return;
    try {
      window.localStorage.setItem(
        preferenceKey,
        JSON.stringify({ model, selectedKeyId }),
      );
    } catch {
      /* Storage is optional. */
    }
  }, [preferenceKey, model, selectedKeyId, preferencesLoaded, keysLoaded]);
  const requestId = React.useRef<string | null>(null),
    epoch = React.useRef(0),
    mounted = React.useRef(true),
    flight = React.useRef(false);
  const base = `/api/projects/${projectId}/security`;
  const loadKeys = React.useCallback(async () => {
    setKeysLoading(true);
    try {
      const items = await listApiKeys();
      if (mounted.current) {
        setKeys(items);
        setKeysLoaded(true);
      }
    } catch (e) {
      if (mounted.current)
        setError(
          e instanceof Error ? e.message : "Connected keys could not load.",
        );
    } finally {
      if (mounted.current) setKeysLoading(false);
    }
  }, []);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      epoch.current++;
    };
  }, []);
  React.useEffect(() => {
    if (configurationOpen || repair) void loadKeys();
  }, [configurationOpen, repair, loadKeys]);
  React.useEffect(() => {
    if (keysLoaded)
      setSelectedKeyId((current) => resolveModelApiKeyId(keys, model, current));
  }, [keys, model, keysLoaded]);
  const changeModel = (value: string) => {
    requestId.current = null;
    setModel(value);
  };
  const needsKey = getModelAccessRequirement(model).requiresUserKey;
  const reviewerControls = (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <ModelSelector
          model={model}
          onChange={changeModel}
          hasGeminiKey={keys.some((key) => key.provider === "gemini")}
          hasOpenAIKey={keys.some((key) => key.provider === "openai")}
          hasOpenCodeKey={keys.some((k) => k.provider === "opencode")}
          hasOllamaKey={keys.some((k) => k.provider === "ollama")}
          hasDeepSeekKey={keys.some((k) => k.provider === "deepseek")}
          disabled={busy || keysLoading}
          showLabel
        />
        <UnifiedKeySelector
          model={model}
          apiKeys={needsKey ? keys : []}
          selectedKeyId={selectedKeyId}
          onKeySelect={(id) => {
            requestId.current = null;
            setSelectedKeyId(id);
          }}
          onAddKey={() => setKeySettingsOpen(true)}
          onManageKeys={() => setKeySettingsOpen(true)}
          disabled={busy || keysLoading}
          showLabel
        />
      </div>
      <dl
        className="grid gap-1 break-words text-sm text-muted"
        aria-label="Selected model and key"
      >
        <div>
          <dt className="inline">Model: </dt>
          <dd className="inline font-medium text-fg">{getModelLabel(model)}</dd>
        </div>
        <div>
          <dt className="inline">Provider: </dt>
          <dd className="inline text-fg">
            {getModelProviderLabel(providerForModelId(model))}
          </dd>
        </div>
        <div>
          <dt className="inline">Key: </dt>
          <dd className="inline text-fg">
            {needsKey
              ? `BYOK · ${keys.find((k) => k.id === selectedKeyId)?.label || "Select a matching key"}`
              : "Platform Key · Bump AI"}
          </dd>
        </div>
      </dl>
    </div>
  );
  const load = React.useCallback(async () => {
    const current = ++epoch.current;
    try {
      const value = await apiClient.get<AppSecurityState>(base);
      if (mounted.current && current === epoch.current) {
        setState(value);
        setError("");
      }
    } catch (e) {
      if (mounted.current && current === epoch.current)
        setError(
          e instanceof Error ? e.message : "Security review could not load.",
        );
    }
  }, [base]);
  React.useEffect(() => {
    if (!active) return;
    void load();
    const timer = setInterval(() => void load(), 10_000);
    return () => {
      clearInterval(timer);
      epoch.current++;
    };
  }, [active, load]);
  const scan = state?.scans[0],
    running = scan?.status === "queued" || scan?.status === "running";
  React.useEffect(() => {
    setSelected([]);
    setRepair(null);
  }, [scan?.id]);
  const perform = async (fn: () => Promise<void>) => {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      if (mounted.current)
        setError(e instanceof Error ? e.message : "The request failed.");
    } finally {
      flight.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const start = () =>
    perform(async () => {
      requestId.current ??= crypto.randomUUID();
      await apiClient.post<AppSecurityScan>(`${base}/scans`, {
        id: requestId.current,
        includeUi: true,
        model,
        selectedKeyId,
      });
      requestId.current = null;
      if (mounted.current) setConfigurationOpen(false);
      await load();
    });
  const prepare = (ids: string[] = selected) => {
    if (!scan) return;
    repairRequestId.current = null;
    setRepair({ kind: "findings", scanId: scan.id, findings: ids });
  };
  return (
    <section
      className="h-full overflow-y-auto bg-canvas p-5 sm:p-8"
      aria-label="Project security"
    >
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-xl font-semibold text-fg">
              <ShieldCheck className="size-5" />
              Security
            </h2>
            <p className="mt-1 text-sm text-muted">
              Review your app’s logic, permissions and data boundaries.
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            <RefreshCw className="size-4" />
            Refresh
          </Button>
        </header>
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-line p-4 text-sm text-fg"
          >
            {error}
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <article className="rounded-xl border border-line bg-surface-1 p-5">
            <h3 className="font-semibold text-fg">Basic build checks</h3>
            <p className="mt-2 text-sm text-fg">
              {!state
                ? "Loading build status…"
                : state.build.succeeded
                  ? "Website built successfully"
                  : "No successful build yet"}
            </p>
            <p className="mt-2 text-sm text-muted">
              Compilation, runtime and navigation smoke checks run during
              builds, alongside checks for the app’s managed backend. Deep review has
              its own status.
            </p>
          </article>
          <article className="rounded-xl border border-line bg-surface-1 p-5">
            <h3 className="font-semibold text-fg">Deep Security Scan</h3>
            <p className="mt-2 text-sm text-muted">
              A separate, read-only review of saved source, actual RLS and
              supported synthetic tests. It does not edit your app or change
              build success.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
              <span>
                {scan ? (
                  <time
                    dateTime={scan.updatedAt}
                    title={new Date(scan.updatedAt).toLocaleString()}
                  >
                    Last scan {relativeScanTime(scan.updatedAt, now)}
                  </time>
                ) : (
                  "Not scanned yet"
                )}
              </span>
              {scan?.status === "completed" && !scan.stale ? (
                <span
                  className="inline-flex items-center gap-1 text-emerald-500"
                  title="Freshness only: this report matches the current saved app. Review coverage and findings separately."
                >
                  <CheckCircle2 className="size-3.5" />
                  Up to date
                </span>
              ) : scan?.stale ? (
                <span className="inline-flex items-center gap-1 text-amber-500">
                  <AlertCircle className="size-3.5" />
                  Needs rescan
                </span>
              ) : null}
            </div>
            {scan?.status === "completed" && (
              <p
                className="mt-2 text-xs text-muted"
                title="Includes queue time."
              >
                Last scan took {scanDuration(scan.createdAt, scan.updatedAt)}
                {scan.result?.coverage === "partial" && (
                  <span className="ml-2 font-medium text-amber-500">
                    Coverage incomplete
                  </span>
                )}
              </p>
            )}
            {running && (
              <p className="mt-2 flex items-center gap-1 text-xs text-muted">
                <Clock className="size-3" />
                {scanDuration(scan.createdAt, now)} elapsed · continues in the
                background
              </p>
            )}
            <Button
              className="mt-4"
              disabled={
                busy ||
                running ||
                !state?.canManage ||
                !!generationDisabledReason
              }
              onClick={() => setConfigurationOpen(true)}
            >
              {running ? "Scan in progress" : "Run Deep Scan"}
            </Button>
            {generationDisabledReason && (
              <p className="mt-2 text-xs text-muted">
                {generationDisabledReason}
              </p>
            )}
          </article>
        </div>
        {!scan && state && (
          <div className="rounded-xl border border-line p-6 text-sm text-muted">
            Deep scan not run. A successful website build does not mean its
            app-specific security has been fully reviewed.
          </div>
        )}
        {scan && (
          <article className="space-y-5 rounded-xl border border-line p-5">
            <div className="flex flex-wrap justify-between gap-2">
              <div>
                <h3 className="font-semibold text-fg">{scan.phase}</h3>
                <p className="mt-1 text-xs text-muted">
                  {new Date(scan.createdAt).toLocaleString()} · {scan.status}
                  {scan.reviewer &&
                    ` · ${scan.reviewer.modelName} (${scan.reviewer.provider})`}
                </p>
              </div>
              {scan.stale && (
                <span className="text-sm font-semibold text-amber-500">
                  Older app version — rerun to review current changes
                </span>
              )}
            </div>
            {running && (
              <p role="status" className="text-sm text-muted">
                This scan continues if you leave this tab. Results will appear
                here.
              </p>
            )}
            {scan.error && (
              <p role="alert" className="text-sm text-fg">
                {scan.error}
              </p>
            )}
            {scan.result && (
              <>
                <p className="text-sm text-fg">
                  Coverage: {scan.result.coverage}. {scan.result.filesReviewed}{" "}
                  source {scan.result.filesReviewed === 1 ? "file" : "files"}{" "}
                  reviewed.
                  {!scan.result.findings.length &&
                    " No findings in the completed checks."}
                </p>
                <details className="rounded-lg border border-line p-3">
                  <summary className="cursor-pointer text-sm font-medium text-fg">
                    Verification details ·{" "}
                    {
                      scan.result.stages.filter((s) =>
                        ["failed", "not_run"].includes(s.status),
                      ).length
                    }{" "}
                    incomplete checks
                  </summary>
                  <div
                    className="mt-3 max-h-64 space-y-2 overflow-y-auto overscroll-contain"
                    tabIndex={0}
                    aria-label="Verification checks"
                  >
                    {scan.result.stages.map((stage) => (
                      <div
                        key={stage.id}
                        className="rounded-lg bg-surface-1 p-3"
                      >
                        <div className="flex justify-between gap-2 text-sm font-medium text-fg">
                          <span>{stage.label}</span>
                          <span>{stage.status.replaceAll("_", " ")}</span>
                        </div>
                        <p className="mt-1 text-xs text-muted">
                          {stage.detail}
                        </p>
                      </div>
                    ))}
                  </div>
                </details>
                {scan.result.stages.some((s) =>
                  ["failed", "not_run"].includes(s.status),
                ) && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={
                      busy ||
                      !state?.canManage ||
                      scan.stale ||
                      !!generationDisabledReason
                    }
                    onClick={() => {
                      repairRequestId.current = null;
                      setRepair({ kind: "verification", scanId: scan.id });
                    }}
                  >
                    Review incomplete checks
                  </Button>
                )}
                <SecurityFindings
                  key={scan.id}
                  findings={scan.result.findings}
                  selected={selected}
                  onSelect={setSelected}
                  onPrepare={(ids) => void prepare(ids)}
                  busy={busy}
                  disabled={
                    !state?.canManage ||
                    scan.stale ||
                    !!generationDisabledReason
                  }
                />
                <details className="text-sm text-muted">
                  <summary className="cursor-pointer font-medium">
                    Scope and limitations
                  </summary>
                  <ul className="mt-2 list-disc space-y-2 pl-5">
                    {scan.result.limitations.map((limitation, i) => (
                      <li key={i}>{limitation}</li>
                    ))}
                  </ul>
                </details>
              </>
            )}
          </article>
        )}
        <DependencyPanel
          projectId={projectId}
          active={active}
          sourceVersion={JSON.stringify(state?.version || null)}
          generationDisabledReason={generationDisabledReason}
          onFix={(selection) => {
            repairRequestId.current = null;
            setRepair(selection);
          }}
        />
      </div>
      <Dialog
        open={configurationOpen}
        onOpenChange={(open) => {
          if (!busy) setConfigurationOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Choose your security reviewer</DialogTitle>
            <DialogDescription>
              Choose a provider, model and matching connected key. Platform
              models are also available. For complex permissions, prefer a
              strong reasoning model such as Opus, GPT Sol or a capable GLM when
              your provider offers it. This picker uses the current builder
              model catalog.
            </DialogDescription>
          </DialogHeader>
          {reviewerControls}
          <p className="text-xs text-muted">
            The selected provider receives a bounded, sanitized source snapshot
            and policy definitions. The reviewer has no editing tools. BYOK uses
            your connected key through the existing credential broker; the key
            is never stored with the scan.
          </p>
          <Button
            disabled={
              busy ||
              keysLoading ||
              (needsKey && !selectedKeyId) ||
              !!generationDisabledReason ||
              !state?.canManage
            }
            onClick={() => void start()}
          >
            Start Deep Scan
          </Button>
        </DialogContent>
      </Dialog>
      <ApiKeySettings
        open={keySettingsOpen}
        onOpenChange={setKeySettingsOpen}
        keys={keys}
        loading={keysLoading}
        onAdd={async (input) => {
          const ok = await addApiKey(input);
          if (ok) await loadKeys();
          return ok;
        }}
        onRemove={async (id) => {
          const ok = await removeApiKey(id);
          if (ok) await loadKeys();
          return ok;
        }}
        onSetDefault={async (id) => {
          const ok = await setDefaultApiKey(id);
          if (ok) await loadKeys();
          return ok;
        }}
      />
      <Dialog
        open={repair !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setRepair(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Choose a model for this fix</DialogTitle>
            <DialogDescription>
              {repair?.kind === "findings"
                ? `Fix ${repair.findings?.length || 0} selected security issue${repair.findings?.length === 1 ? "" : "s"}.`
                : repair?.kind === "verification"
                  ? "Review incomplete security checks."
                  : "Fix project dependency issues."}{" "}
              The agent fetches the selected evidence through tools after you
              confirm. Normal model usage applies.
            </DialogDescription>
          </DialogHeader>
          {reviewerControls}
          {error && (
            <p role="alert" className="text-sm text-amber-500">
              {error}
            </p>
          )}
          <Button
            disabled={
              !!generationDisabledReason ||
              !repair ||
              (repair?.kind !== "dependencies" && scan?.stale) ||
              busy ||
              !state?.canManage ||
              keysLoading ||
              (needsKey && !selectedKeyId)
            }
            onClick={() =>
              void perform(async () => {
                if (!repair || generationDisabledReason) return;
                repairRequestId.current ??= crypto.randomUUID();
                const result = await apiClient.post<{
                  id: string;
                  message: string;
                }>(`${base}/repairs`, {
                  id: repairRequestId.current,
                  ...repair,
                });
                if (!mounted.current) return;
                setRepair(null);
                repairRequestId.current = null;
                onUpdateApp(result.message, {
                  model,
                  selectedKeyId,
                  securityRepairId: result.id,
                });
              })
            }
          >
            {busy ? "Starting fix…" : "Start fix"}
          </Button>
        </DialogContent>
      </Dialog>
    </section>
  );
}
