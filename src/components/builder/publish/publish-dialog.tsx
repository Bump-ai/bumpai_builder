"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowLeft,
  BookOpen,
  Check,
  ExternalLink,
  Globe,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  UserCheck,
  Users,
} from "lucide-react";
import type { MemberRecord, PublishState, SiteVisibility } from "@/types";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusDot } from "@/components/ui/status-dot";
import { EmptyState } from "@/components/ui/empty-state";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyButton } from "@/components/common/copy-button";
import { SubdomainInput, sanitizeSubdomain, type SubdomainStatus } from "./subdomain-input";
import { relativeTime, slugify } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PUBLISHED_ADDRESS_PREFIX, PUBLISHED_ADDRESS_SUFFIX } from "@/lib/published-address";
import { ApiError } from "@/lib/api/client";

type View = "main" | "visibility" | "members" | "customDomain" | "confirmUnpublish";

const VISIBILITY: Record<SiteVisibility, { label: string; description: string; icon: typeof Globe }> = {
  public: { label: "Public", description: "Anyone with the link can view your app.", icon: Globe },
  workspace: { label: "Workspace", description: "Only members of this workspace can view.", icon: Users },
  selected: { label: "Selected members", description: "Only the members you choose can view.", icon: UserCheck },
};

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  projectName: string;
  workspaceId?: string | null;
  publish: PublishState;
  isAgentRunning: boolean;
  members: MemberRecord[];
  onDeploy: (subdomain: string) => Promise<void>;
  onUnpublish: () => Promise<void>;
  onUpdateVisibility: (v: SiteVisibility, members: string[]) => Promise<void>;
  onAddDomain: (domain: string) => Promise<void>;
  onRemoveDomain: () => Promise<void>;
  onCheckDomainStatus: () => Promise<void>;
}

export function PublishDialog(props: Props) {
  const { open, onOpenChange, projectName, publish, members, isAgentRunning } = props;
  const [view, setView] = React.useState<View>("main");
  const [subdomain, setSubdomain] = React.useState("");
  const [subStatus, setSubStatus] = React.useState<SubdomainStatus>("idle");
  const [selectedMembers, setSelectedMembers] = React.useState<string[]>([]);
  const [domainInput, setDomainInput] = React.useState("");
  const [deploying, setDeploying] = React.useState(false);
  const [limitMessage, setLimitMessage] = React.useState("");

  React.useEffect(() => {
    if (open) {
      setView("main");
      setSubdomain(publish.subdomain || slugify(projectName));
      setSelectedMembers(publish.allowedMembers);
      setDomainInput("");
      setLimitMessage("");
    }
  }, [open, publish.subdomain, publish.allowedMembers, projectName]);

  const subdomainValid = subdomain.trim().length >= 3 && subStatus === "available";
  const otherMembers = members.filter((m) => !m.isCurrentUser);

  const title =
    view === "visibility" ? "Site visibility"
    : view === "members" ? "Select members"
    : view === "customDomain" ? "Custom domain"
    : view === "confirmUnpublish" ? "Unpublish site"
    : publish.isPublished ? "Published site" : "Publish to web";

  const deploy = async (override?: string) => {
    if (deploying || isAgentRunning) return;
    const target = (override ?? subdomain).trim();
    // Pre-publish requires a confirmed-available subdomain; an inline re-publish
    // (override) just needs a valid ≥3-char value (docs: PublishedUrlBar edit).
    if (override === undefined ? !subdomainValid : target.length < 3) return;
    if (override !== undefined) setSubdomain(target);
    setDeploying(true);
    setLimitMessage("");
    try {
      await props.onDeploy(target);
    } catch (error) {
      if (error instanceof ApiError && error.fields?.code === "PUBLISHED_SITE_LIMIT") setLimitMessage(error.message);
    } finally {
      setDeploying(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* This dialog is a compact multi-view panel with no prose body, so it has no
          DialogDescription. `aria-describedby={undefined}` is Radix's documented
          opt-out — without it Radix points aria-describedby at an id that does not
          exist, which is both a console warning and a real screen-reader dead end. */}
      <DialogContent className="max-w-md gap-0 p-0" aria-describedby={undefined}>
        {/* Header */}
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          {view !== "main" && (
            <button
              type="button"
              aria-label="Back"
              onClick={() => setView(view === "members" ? "visibility" : "main")}
              className="-ml-1 grid size-8 place-items-center rounded-md text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <ArrowLeft className="size-4" />
            </button>
          )}
          {/* Was a raw <h2>: Radix derives the dialog's accessible name from
              DialogTitle, so an <h2> left this dialog unnamed for screen readers. */}
          <DialogTitle className="text-base">{title}</DialogTitle>
        </div>

        <div className="max-h-[70vh] overflow-y-auto p-4">
          {view === "main" && limitMessage && (
            <div role="alert" className="mb-4 rounded-md border border-line bg-surface-2 p-3 text-sm">
              <p>{limitMessage}</p>
              <Link className="mt-2 inline-block font-medium text-brand-text underline" href={props.workspaceId
                ? `/settings/billing?workspace=${encodeURIComponent(props.workspaceId)}#plan-options` : "/pricing"}>
                View upgrade options
              </Link>
            </div>
          )}
          {view === "main" && (
            <MainView
              {...props}
              subdomain={subdomain}
              setSubdomain={setSubdomain}
              setSubStatus={setSubStatus}
              subdomainValid={subdomainValid}
              deploying={deploying}
              onDeploy={deploy}
              goVisibility={() => setView("visibility")}
              goDomain={() => setView("customDomain")}
              goUnpublish={() => setView("confirmUnpublish")}
            />
          )}

          {view === "visibility" && (
            <div className="flex flex-col gap-2">
              {(Object.keys(VISIBILITY) as SiteVisibility[]).map((key) => {
                const v = VISIBILITY[key];
                const Icon = v.icon;
                const active = publish.visibility === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      if (key === "selected") setView("members");
                      else {
                        void props.onUpdateVisibility(key, publish.allowedMembers)
                          .then(() => setView("main"))
                          .catch(() => {});
                      }
                    }}
                    className={cn(
                      "flex items-start gap-3 rounded-md border bg-surface-2 p-3 text-left transition-colors hover:border-line-strong",
                      active ? "border-brand" : "border-line",
                    )}
                  >
                    <Icon className="mt-0.5 size-4 shrink-0 text-fg-subtle" />
                    <span className="flex flex-1 flex-col gap-0.5">
                      <span className="text-sm font-medium text-fg">{v.label}</span>
                      <span className="text-xs text-fg-muted">{v.description}</span>
                    </span>
                    {active && <Check className="mt-0.5 size-4 shrink-0 text-brand" />}
                  </button>
                );
              })}
            </div>
          )}

          {view === "members" && (
            <div className="flex flex-col gap-3">
              {otherMembers.length === 0 ? (
                <EmptyState icon={<Users />} title="No other members" description="No other members in this workspace to select." />
              ) : (
                <div className="flex flex-col gap-1">
                  {otherMembers.map((m) => {
                    const checked = selectedMembers.includes(m.id);
                    return (
                      <label key={m.id} className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 hover:bg-surface-3">
                        <Checkbox
                          checked={checked}
                          onCheckedChange={() =>
                            setSelectedMembers((prev) => (checked ? prev.filter((id) => id !== m.id) : [...prev, m.id]))
                          }
                        />
                        <span className="flex flex-col">
                          <span className="text-sm font-medium text-fg">{m.name}</span>
                          <span className="text-xs text-fg-subtle">{m.email}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
              <Button
                onClick={() => {
                  void props.onUpdateVisibility("selected", selectedMembers)
                    .then(() => setView("visibility"))
                    .catch(() => {});
                }}
              >
                Save
              </Button>
            </div>
          )}

          {view === "customDomain" && (
            <CustomDomainView
              domain={publish.customDomain}
              domainInput={domainInput}
              setDomainInput={setDomainInput}
              onAdd={() => props.onAddDomain(domainInput.trim())}
              onRemove={props.onRemoveDomain}
              onCheckStatus={props.onCheckDomainStatus}
            />
          )}

          {view === "confirmUnpublish" && (
            <div className="flex flex-col gap-4">
              <p className="text-sm leading-relaxed text-fg-muted">
                Your site will go offline immediately and visitors will see a 404. Your files and code are safe.
                {publish.customDomain && " Any connected custom domain will stop working."}
              </p>
              <div className="flex items-center justify-end gap-2">
                <Button variant="ghost" onClick={() => setView("main")}>Cancel</Button>
                <Button
                  variant="destructive"
                  onClick={() =>
                    void props.onUnpublish().then(() => setView("main")).catch(() => {})
                  }
                >
                  Unpublish
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function MainView({
  publish,
  isAgentRunning,
  subdomain,
  setSubdomain,
  setSubStatus,
  subdomainValid,
  deploying,
  onDeploy,
  goVisibility,
  goDomain,
  goUnpublish,
}: Props & {
  subdomain: string;
  setSubdomain: (v: string) => void;
  setSubStatus: (s: SubdomainStatus) => void;
  subdomainValid: boolean;
  deploying: boolean;
  onDeploy: (override?: string) => Promise<void>;
  goVisibility: () => void;
  goDomain: () => void;
  goUnpublish: () => void;
}) {
  const [editing, setEditing] = React.useState(false);
  const [editValue, setEditValue] = React.useState(publish.subdomain);
  const busyMessageId = React.useId();
  const publishDisabled = deploying || isAgentRunning;
  const editValid = editValue.trim().length >= 3 && editValue.trim() !== subdomain.trim();

  const visIcon = VISIBILITY[publish.visibility].icon;
  const VisIcon = visIcon;

  return (
    <div className="flex flex-col gap-4">
      {publish.isPublished && publish.publishedUrl ? (
        <div className="flex flex-col gap-2 rounded-md border border-line bg-surface-2 p-3">
          <div className="flex items-center gap-2">
            <StatusDot tone="brand" pulse />
            <span className="text-sm font-medium text-fg">Live</span>
            {publish.lastPublishedAt && (
              <span className="ml-auto text-xs text-fg-subtle">Published {relativeTime(publish.lastPublishedAt)}</span>
            )}
          </div>
          {editing ? (
            <div className="flex items-center gap-2">
              {PUBLISHED_ADDRESS_PREFIX && <span className="shrink-0 text-xs text-fg-subtle">{PUBLISHED_ADDRESS_PREFIX}</span>}
              <Input value={editValue} onChange={(e) => setEditValue(sanitizeSubdomain(e.target.value))} className="h-8 min-w-0 flex-1" />
              <span className="text-xs text-fg-subtle">{PUBLISHED_ADDRESS_SUFFIX}</span>
              <Button size="sm" disabled={!editValid || publishDisabled} aria-describedby={isAgentRunning ? busyMessageId : undefined}
                onClick={() => { void onDeploy(editValue); setEditing(false); }}>Save</Button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <span className="flex-1 truncate font-mono text-sm text-fg">{publish.publishedUrl}</span>
              <CopyButton value={publish.publishedUrl} label="Copy URL" />
              <Button variant="ghost" size="icon-sm" onClick={() => { setEditValue(subdomain); setEditing(true); }} aria-label="Edit subdomain"><Pencil /></Button>
              <Button asChild variant="ghost" size="icon-sm" aria-label="Open published site">
                <a href={publish.publishedUrl} target="_blank" rel="noreferrer"><ExternalLink /></a>
              </Button>
            </div>
          )}
        </div>
      ) : (
        <SubdomainInput value={subdomain} onChange={setSubdomain} onStatusChange={setSubStatus} />
      )}

      {isAgentRunning && (
        <div id={busyMessageId} role="status" className="flex gap-2.5 rounded-md border border-line bg-surface-2 px-3 py-2.5">
          <LoaderCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-brand-text motion-safe:animate-spin" />
          <div>
            <p className="text-sm font-medium text-fg">Bump is working on this project</p>
            <p className="mt-0.5 text-xs leading-5 text-fg-muted">You can publish once the current run finishes.</p>
          </div>
        </div>
      )}

      {publish.isPublished ? (
        <>
          <Button className="w-full" onClick={() => void onDeploy(publish.subdomain)} disabled={!publish.subdomain || publishDisabled}
            aria-describedby={isAgentRunning ? busyMessageId : undefined} loading={deploying}>
            <Upload />
            {deploying ? "Publishing…" : "Publish changes"}
          </Button>
          <Button asChild variant="secondary" className="w-full">
            <a href={publish.publishedUrl ?? "#"} target="_blank" rel="noreferrer">
              <ExternalLink />
              Open published site
            </a>
          </Button>
        </>
      ) : (
        <Button className="w-full" onClick={() => void onDeploy()} disabled={!subdomainValid || publishDisabled}
          aria-describedby={isAgentRunning ? busyMessageId : undefined} loading={deploying}>
          <Upload />
          {deploying ? "Publishing…" : "Deploy Now"}
        </Button>
      )}

      {/* Entry rows */}
      <div className="flex flex-col divide-y divide-line rounded-md border border-line">
        <Row icon={<VisIcon className="size-4" />} label="Visibility" value={VISIBILITY[publish.visibility].label} onClick={goVisibility} />
        <Row
          icon={<Globe className="size-4" />}
          label="Custom domain"
          value={publish.customDomain?.name ?? "None for this project"}
          statusDot={publish.customDomain ? (publish.customDomain.status === "active" ? "brand" : publish.customDomain.status === "failed" ? "danger" : "muted") : undefined}
          onClick={goDomain}
        />
      </div>

      {publish.isPublished && (
        <Button variant="ghost" className="w-full text-danger-text hover:text-danger-text" onClick={goUnpublish}>
          <Trash2 />
          Unpublish
        </Button>
      )}
    </div>
  );
}

function Row({
  icon,
  label,
  value,
  statusDot,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  statusDot?: "brand" | "danger" | "muted";
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-2.5 px-3 py-2.5 text-left transition-colors first:rounded-t-md last:rounded-b-md hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
    >
      <span className="text-fg-subtle">{icon}</span>
      <span className="text-sm text-fg-muted">{label}</span>
      <span className="ml-auto flex items-center gap-1.5 text-sm text-fg">
        {statusDot && <StatusDot tone={statusDot} />}
        {value}
      </span>
    </button>
  );
}

export function CustomDomainView({
  domain,
  domainInput,
  setDomainInput,
  onAdd,
  onRemove,
  onCheckStatus,
  canManage = true,
}: {
  domain: PublishState["customDomain"];
  domainInput: string;
  setDomainInput: (v: string) => void;
  onAdd: () => Promise<void>;
  onRemove: () => Promise<void>;
  onCheckStatus: () => Promise<void>;
  canManage?: boolean;
}) {
  const [checking, setChecking] = React.useState(false);
  const [updating, setUpdating] = React.useState(false);
  const update = async (action: () => Promise<void>) => {
    if (!canManage || updating) return;
    setUpdating(true);
    try {
      await action();
    } catch {
      // The parent reports the backend error.
    } finally {
      setUpdating(false);
    }
  };

  const checkStatus = async () => {
    setChecking(true);
    try {
      await onCheckStatus();
    } catch {
      // The parent owns error messaging.
    } finally {
      setChecking(false);
    }
  };

  const setupGuide = (
    <Link href="/docs/custom-domains" target="_blank" rel="noreferrer" className="inline-flex w-fit items-center gap-1.5 text-sm font-medium text-brand-text hover:underline">
      <BookOpen className="size-4 shrink-0" aria-hidden="true" />
      Custom domain setup guide <span className="sr-only">(opens in a new tab)</span>
    </Link>
  );

  if (!domain) {
    const valid = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domainInput.trim());
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-fg-muted">
          Connect one hostname you own. To use both addresses, connect <code>www</code> here and set up an HTTPS redirect from the bare domain.
        </p>
        {setupGuide}
        <div className="flex items-center gap-2">
          <Input aria-label="Domain name" disabled={!canManage || updating} value={domainInput} onChange={(e) => setDomainInput(e.target.value)} placeholder="www.example.com" className="min-w-0 flex-1" />
          <Button onClick={() => void update(onAdd)} loading={updating} disabled={!canManage || !valid}><Plus /> Connect</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2 rounded-md border border-line bg-surface-2 px-3 py-2.5">
        <StatusDot tone={domain.status === "active" ? "brand" : domain.status === "failed" ? "danger" : "muted"} />
        <span className="flex-1 truncate font-mono text-sm text-fg">{domain.name}</span>
        <span className="text-xs capitalize text-fg-subtle">{domain.status}</span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Remove domain"
          disabled={!canManage || updating || checking}
          onClick={() => void update(onRemove)}
        >
          <Trash2 />
        </Button>
      </div>

      {domain.authentication?.status === "action_required" && (
        <p role="alert" className="text-sm leading-relaxed text-danger-text">
          {domain.authentication.message || "Check status again to finish setting up app sign-in links for this domain."}
        </p>
      )}
      {domain.authentication?.status === "ready" && (
        <p role="status" className="text-xs text-fg-muted">App sign-in URLs are configured for this domain.</p>
      )}

      <div className="flex flex-col gap-3 rounded-md border border-line p-3">
        <p className="text-xs font-medium text-fg">DNS records</p>
        {domain.cnameRecord?.value && (
          <div className="flex flex-col gap-2">
            <p className="text-xs leading-relaxed text-fg-muted">
              Add this CNAME at your DNS provider. If you use Cloudflare DNS, set this record to DNS only.
            </p>
            <DnsField label="Type" value="CNAME" />
            <DnsField label="Name" value={domain.cnameRecord.name} />
            <DnsField label="Target" value={domain.cnameRecord.value} />
          </div>
        )}
        {domain.status !== "active" && (
          <>
            <p className="text-xs font-medium text-fg">Ownership and TLS verification</p>
            <p className="text-xs leading-relaxed text-fg-muted">
              {domain.txtRecords?.length
                ? "Add each TXT value as a separate record, even if the names match. Select Check status again to see whether more certificate records are needed."
                : "Select Check status to load the verification records when they become available."}
            </p>
            {domain.txtRecords?.length ? (
              <div className="flex flex-col gap-2">
                {domain.txtRecords.map((record, index) => (
                  <div key={`${record.name}-${index}`} className="flex flex-col gap-2 border-t border-line pt-2 first:border-t-0 first:pt-0">
                    <DnsField label="Type" value="TXT" />
                    <DnsField label="Name" value={record.name} />
                    <DnsField label="Content" value={record.value} />
                  </div>
                ))}
              </div>
            ) : null}
          </>
        )}
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => void checkStatus()} loading={checking} disabled={!canManage || updating}>
            {!checking && <RefreshCw />}
            Check status
          </Button>
          {domain.status === "failed" && <span className="text-xs text-danger-text">Verification failed</span>}
        </div>
      </div>
      {setupGuide}
    </div>
  );
}

function DnsField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-14 shrink-0 text-xs text-fg-subtle">{label}</span>
      <code className="flex-1 truncate rounded bg-surface-2 px-2 py-1 font-mono text-xs text-fg">{value}</code>
      <CopyButton value={value} label={`Copy ${label}`} />
    </div>
  );
}
