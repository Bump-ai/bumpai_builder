"use client";

import * as React from "react";
import { useUser } from "@auth0/nextjs-auth0/client";
import { ChevronLeft, ChevronRight, Download, Link2, MoreHorizontal, MoreVertical, UserPlus } from "lucide-react";
import type { MemberRecord, MemberRecordType, WorkspaceRole } from "@/types";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { Tag } from "@/components/ui/tag";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useWorkspace } from "@/contexts/workspace-context";
import { toast } from "@/lib/toast";
import { shortDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  changeMemberRole,
  listMembers,
  removeProjectCollaborator,
  removeMember,
  revokeProjectInvite,
  revokeInvite,
  setProjectCollaboratorCreditLimit,
  setMemberCreditLimit,
} from "@/lib/api/workspaces";
import { InviteLinkModal, InviteMemberModal } from "./invite-modals";
import { ChangeRoleModal, CreditLimitModal } from "./member-action-modals";

type Tab = "all" | "members" | "collaborators" | "invitations";
const TABS: { value: Tab; label: string }[] = [
  { value: "all", label: "All" },
  { value: "members", label: "Members" },
  { value: "collaborators", label: "Collaborators" },
  { value: "invitations", label: "Invitations" },
];
const INVITE_TYPES: MemberRecordType[] = ["email_invite", "link_invite", "project_invite"];
const EDITABLE_ROLES: WorkspaceRole[] = ["admin", "editor", "viewer"];
const PAGE_SIZE = 10;
const MEMBERS_SYNC_INTERVAL_MS = 5_000;

export function MembersView() {
  const { user } = useUser();
  const {
    activeWorkspace,
    activeWorkspaceId,
    isLoading: isWorkspaceLoading,
  } = useWorkspace();
  const [records, setRecords] = React.useState<MemberRecord[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [tab, setTab] = React.useState<Tab>("all");
  const [search, setSearch] = React.useState("");
  const [roleFilter, setRoleFilter] = React.useState<"all" | WorkspaceRole>("all");
  const [page, setPage] = React.useState(1);

  const [inviteOpen, setInviteOpen] = React.useState(false);
  const [linkOpen, setLinkOpen] = React.useState(false);
  const [roleTarget, setRoleTarget] = React.useState<MemberRecord | null>(null);
  const [updatingRoleId, setUpdatingRoleId] = React.useState<string | null>(null);
  const [creditTarget, setCreditTarget] = React.useState<MemberRecord | null>(null);
  const [removeTarget, setRemoveTarget] = React.useState<MemberRecord | null>(null);
  const loadSequence = React.useRef(0);
  const backgroundLoadRef = React.useRef(false);

  const canManage = Boolean(activeWorkspace && ["owner", "admin"].includes(activeWorkspace.role));
  const hasPendingInvites = records.some((record) => INVITE_TYPES.includes(record.type));

  const load = React.useCallback(async (showLoading = true) => {
    const requestId = ++loadSequence.current;
    if (!activeWorkspaceId) {
      if (isWorkspaceLoading) {
        setIsLoading(true);
      } else {
        setRecords([]);
        setIsLoading(false);
      }
      return;
    }

    if (showLoading) setIsLoading(true);
    try {
      const nextRecords = await listMembers(activeWorkspaceId);
      if (requestId === loadSequence.current) setRecords(nextRecords);
    } finally {
      if (requestId === loadSequence.current) setIsLoading(false);
    }
  }, [activeWorkspaceId, isWorkspaceLoading]);

  React.useEffect(() => {
    void load(true);
    const refresh = () => void load(false);
    const events = ["refreshMembersList", "workspaceChanged"];
    events.forEach((e) => window.addEventListener(e, refresh));
    return () => events.forEach((e) => window.removeEventListener(e, refresh));
  }, [load]);

  React.useEffect(() => {
    if (!activeWorkspaceId || !hasPendingInvites) return;

    const refreshQuietly = () => {
      if (backgroundLoadRef.current) return;
      backgroundLoadRef.current = true;
      void load(false)
        .catch(() => {})
        .finally(() => {
          backgroundLoadRef.current = false;
        });
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refreshQuietly();
    };
    const interval = window.setInterval(refreshQuietly, MEMBERS_SYNC_INTERVAL_MS);
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [activeWorkspaceId, hasPendingInvites, load]);

  const handleInviteCreated = React.useCallback((record: MemberRecord | null) => {
    if (record) {
      setRecords((current) => [
        record,
        ...current.filter((item) => !(item.type === record.type && item.id === record.id)),
      ]);
    }
    void load(false);
  }, [load]);

  React.useEffect(() => setPage(1), [tab, search, roleFilter]);

  const memberCount = records.filter((r) => r.type === "member").length;
  const collaboratorCount = records.filter((r) => r.type === "collaborator").length;

  const filtered = records
    .filter((r) => {
      if (tab === "members") return r.type === "member";
      if (tab === "collaborators") return r.type === "collaborator";
      if (tab === "invitations") return INVITE_TYPES.includes(r.type);
      return true;
    })
    .filter((r) => {
      const q = search.trim().toLowerCase();
      return !q || r.name.toLowerCase().includes(q) || r.email.toLowerCase().includes(q);
    })
    .filter((r) => roleFilter === "all" || r.role === roleFilter);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageRecords = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const isInvite = (r: MemberRecord) => INVITE_TYPES.includes(r.type);

  const exportCsv = () => {
    const header = ["Name", "Email", "Role", "Projects", "Joined", "Credit limit"];
    const rows = filtered.map((r) => [
      r.name,
      r.email,
      r.role,
      String(r.projects),
      r.joinedAt ? shortDate(r.joinedAt) : "",
      r.creditLimit != null ? String(r.creditLimit) : "Unlimited",
    ]);
    const csv = [header, ...rows].map((row) => row.map((c) => `"${c}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `workspace_people_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const saveMemberRole = async (target: MemberRecord, role: WorkspaceRole) => {
    if (!activeWorkspaceId || target.role === role) return;
    const previousRole = target.role;
    setUpdatingRoleId(target.id);
    setRecords((current) =>
      current.map((record) => (record.id === target.id ? { ...record, role } : record)),
    );
    try {
      await changeMemberRole(activeWorkspaceId, target.id, role);
      toast({ title: "Role updated", variant: "success" });
    } catch (error) {
      setRecords((current) =>
        current.map((record) =>
          record.id === target.id ? { ...record, role: previousRole } : record,
        ),
      );
      toast({
        title: "Couldn't update the role",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
      throw error;
    } finally {
      setUpdatingRoleId(null);
    }
  };

  const doChangeRole = async (role: WorkspaceRole) => {
    const target = roleTarget;
    if (!target) return;
    await saveMemberRole(target, role);
    setRoleTarget(null);
  };
  const doSetCredit = async (limit: number | null) => {
    const target = creditTarget;
    if (!activeWorkspaceId || !target) return;
    try {
      if (target.type === "collaborator" && target.projectId) {
        await setProjectCollaboratorCreditLimit(target.projectId, target.id, limit);
      } else {
        await setMemberCreditLimit(activeWorkspaceId, target.id, limit);
      }
      setCreditTarget(null);
      toast({ title: "Credit limit updated", variant: "success" });
      void load(false);
    } catch (error) {
      toast({
        title: "Couldn't update the credit limit",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
      throw error;
    }
  };
  const doRemove = async () => {
    const target = removeTarget;
    if (!target || !activeWorkspaceId) return;
    try {
      if (target.type === "project_invite" && target.projectId) {
        await revokeProjectInvite(target.projectId, target.id);
      } else if (target.type === "email_invite" || target.type === "link_invite") {
        await revokeInvite(activeWorkspaceId, target.id, target.type === "link_invite" ? "link" : "email");
      } else if (target.type === "collaborator" && target.projectId) {
        await removeProjectCollaborator(target.projectId, target.id);
      } else {
        await removeMember(activeWorkspaceId, target.id);
      }
      setRemoveTarget(null);
      toast({ title: isInvite(target) ? "Invitation revoked" : "Removed from workspace", variant: "destructive" });
      void load(false);
    } catch (error) {
      toast({
        title: isInvite(target) ? "Couldn't revoke the invitation" : "Couldn't remove this person",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
      throw error;
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight text-fg sm:text-3xl">People</h1>
        <p className="text-sm text-fg-muted">
          <span className="tabular font-medium text-fg">{memberCount}</span>{" "}
          {memberCount === 1 ? "builder" : "builders"} and{" "}
          <span className="tabular font-medium text-fg">{collaboratorCount}</span>{" "}
          {collaboratorCount === 1 ? "collaborator" : "collaborators"}
        </p>
      </div>

      {/* One box */}
      <div className="overflow-hidden rounded-lg border border-line bg-surface-1 shadow-card">
        {/* Toolbar */}
        <div className="flex flex-col gap-4 border-b border-line p-4 sm:p-5">
          <div className="flex items-center gap-1 overflow-x-auto">
            {TABS.map((t) => (
              <button
                key={t.value}
                type="button"
                onClick={() => setTab(t.value)}
                className={cn(
                  "relative whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                  tab === t.value ? "bg-surface-2 font-semibold text-fg" : "font-medium text-fg-muted hover:text-fg",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <SearchInput value={search} onValueChange={setSearch} placeholder="Search people…" className="sm:max-w-xs" />
            <Select value={roleFilter} onValueChange={(v) => setRoleFilter(v as "all" | WorkspaceRole)}>
              <SelectTrigger className="w-36 capitalize"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All roles</SelectItem>
                {(["owner", "admin", "editor", "viewer"] as WorkspaceRole[]).map((r) => (
                  <SelectItem key={r} value={r} className="capitalize">{r}</SelectItem>
                ))}
              </SelectContent>
            </Select>

            <div className="flex items-center gap-2 sm:ml-auto">
              {/* Desktop actions */}
              <div className="hidden items-center gap-2 md:flex">
                <Button variant="secondary" onClick={exportCsv}>
                  <Download />
                  Export CSV
                </Button>
                {canManage && activeWorkspace?.role !== "viewer" && (
                  <Button variant="secondary" onClick={() => setLinkOpen(true)}>
                    <Link2 />
                    Invite link
                  </Button>
                )}
              </div>
              {canManage && (
                <Button onClick={() => setInviteOpen(true)}>
                  <UserPlus />
                  Invite members
                </Button>
              )}
              {/* Mobile overflow */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="secondary" size="icon" aria-label="More actions" className="md:hidden">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={exportCsv}><Download /> Export CSV</DropdownMenuItem>
                  <DropdownMenuItem disabled={!canManage} onSelect={() => setLinkOpen(true)}><Link2 /> Invite link</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs font-medium text-fg-subtle">
                <th className="px-5 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Role</th>
                <th className="hidden px-4 py-3 text-right font-medium lg:table-cell">Projects</th>
                <th className="hidden px-4 py-3 font-medium lg:table-cell">Joined</th>
                <th className="hidden px-4 py-3 text-right font-medium md:table-cell">Credit limit</th>
                <th className="hidden px-4 py-3 text-right font-medium xl:table-cell">Total usage</th>
                <th className="hidden px-4 py-3 text-right font-medium xl:table-cell">This month</th>
                <th className="w-12 py-3 pr-4" />
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan={8} className="px-5 py-12 text-center text-sm text-fg-subtle">Loading members…</td>
                </tr>
              ) : pageRecords.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-5 py-12 text-center text-sm text-fg-subtle">No records found.</td>
                </tr>
              ) : (
                pageRecords.map((r) => {
                  const isCurrentUser = r.isCurrentUser || r.id === user?.sub;
                  return (
                  <tr key={`${r.type}-${r.id}`} className="border-b border-line last:border-0 hover:bg-surface-2">
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-3">
                        <Avatar name={r.name} size="sm" />
                        <div className="flex min-w-0 flex-col">
                          <span className="truncate font-medium text-fg">
                            {r.name}
                            {isCurrentUser && <span className="text-fg-subtle"> (you)</span>}
                          </span>
                          <span className="truncate text-xs text-fg-subtle">{r.email}</span>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="flex items-center gap-2">
                        {canManage &&
                        r.type === "member" &&
                        !isCurrentUser &&
                        r.role !== "owner" ? (
                          <Select
                            value={r.role}
                            disabled={updatingRoleId === r.id}
                            onValueChange={(role) => {
                              void saveMemberRole(r, role as WorkspaceRole).catch(() => undefined);
                            }}
                          >
                            <SelectTrigger
                              className="h-8 w-28 capitalize"
                              aria-label={`Change ${r.name}'s role`}
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {EDITABLE_ROLES.map((role) => (
                                <SelectItem key={role} value={role} className="capitalize">
                                  {role}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <span className="capitalize text-fg-muted">{r.role}</span>
                        )}
                        {isInvite(r) && <Tag>Pending</Tag>}
                      </span>
                    </td>
                    <td className="hidden px-4 py-3 text-right tabular text-fg-muted lg:table-cell">{r.projects}</td>
                    <td className="hidden whitespace-nowrap px-4 py-3 text-fg-muted lg:table-cell">
                      {r.joinedAt ? shortDate(r.joinedAt) : "—"}
                    </td>
                    <td className="hidden px-4 py-3 text-right tabular text-fg-muted md:table-cell">
                      {r.creditLimit != null ? r.creditLimit : "Unlimited"}
                    </td>
                    <td className="hidden px-4 py-3 text-right tabular text-fg-muted xl:table-cell">
                      {r.type === "member" ? (r.totalUsage ?? 0) : "—"}
                    </td>
                    <td className="hidden px-4 py-3 text-right tabular text-fg-muted xl:table-cell">—</td>
                    <td className="py-3 pr-4">
                      {canManage && !isCurrentUser && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              aria-label={`${r.name} actions`}
                              className="grid size-8 place-items-center rounded-md text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                            >
                              <MoreVertical className="size-4" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {r.type === "member" && (
                              <DropdownMenuItem onSelect={() => setRoleTarget(r)}>Change role</DropdownMenuItem>
                            )}
                            {(r.type === "member" || r.type === "collaborator") && (
                              <DropdownMenuItem onSelect={() => setCreditTarget(r)}>Set credit limit</DropdownMenuItem>
                            )}
                            <DropdownMenuItem destructive onSelect={() => setRemoveTarget(r)}>
                              {isInvite(r) ? "Revoke invitation" : r.type === "collaborator" ? "Remove from project" : "Remove from workspace"}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </td>
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-line px-5 py-3">
            <span className="text-xs text-fg-subtle">
              Page <span className="tabular">{page}</span> of <span className="tabular">{totalPages}</span>
            </span>
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="icon-sm" disabled={page === 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">
                <ChevronLeft />
              </Button>
              <Button variant="ghost" size="icon-sm" disabled={page === totalPages} onClick={() => setPage((p) => p + 1)} aria-label="Next page">
                <ChevronRight />
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Modals */}
      <InviteMemberModal
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        workspaceId={activeWorkspaceId}
        onCreated={handleInviteCreated}
      />
      <InviteLinkModal
        open={linkOpen}
        onOpenChange={setLinkOpen}
        workspaceId={activeWorkspaceId}
        onCreated={handleInviteCreated}
      />
      <ChangeRoleModal member={roleTarget} onOpenChange={(v) => !v && setRoleTarget(null)} onSave={doChangeRole} />
      <CreditLimitModal member={creditTarget} onOpenChange={(v) => !v && setCreditTarget(null)} onSave={doSetCredit} />
      <ConfirmDialog
        open={removeTarget !== null}
        onOpenChange={(v) => !v && setRemoveTarget(null)}
        title={removeTarget && isInvite(removeTarget) ? "Revoke this invitation?" : "Remove this person?"}
        description={
          removeTarget && isInvite(removeTarget)
            ? "The invitation link or email invite will stop working."
            : `${removeTarget?.name ?? "This person"} will lose access to the workspace.`
        }
        confirmText={removeTarget && isInvite(removeTarget) ? "Revoke" : "Remove"}
        icon="alert"
        onConfirm={doRemove}
      />
    </div>
  );
}
