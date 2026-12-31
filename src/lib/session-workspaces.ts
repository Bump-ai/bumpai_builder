import type { Workspace, WorkspaceCredits } from "@/types";
import { slugify } from "@/lib/format";
import { FREE_WELCOME_CREDITS } from "../../server/billing/catalog";

/**
 * Session-scoped workspace store used ONLY when no backend is connected, so the
 * documented Workspace Switcher (current workspace, role, member count, credits,
 * switch, create) is fully usable and demonstrable locally — mirroring the
 * offline-first pattern in session-projects.ts. A backend simply replaces the
 * data source later; it does not change whether the UI works.
 *
 * Unlike projects (which start empty), every user always belongs to at least
 * one workspace — their personal workspace — so the store yields a default
 * personal workspace when empty rather than "no workspace".
 */
const KEY = "bump_session_workspaces";

/** Local fallback mirrors the production new-account welcome grant. */
function defaultCredits(): WorkspaceCredits {
  return { used: 0, remaining: FREE_WELCOME_CREDITS, total: FREE_WELCOME_CREDITS };
}

function uuid(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `ws-${Date.now()}`;
}

function read(): Workspace[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(window.sessionStorage.getItem(KEY) ?? "[]") as Workspace[];
  } catch {
    return [];
  }
}

function write(list: Workspace[]): void {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(KEY, JSON.stringify(list));
}

/** The always-present personal workspace (the current user is its sole owner). */
function personalWorkspace(): Workspace {
  return {
    id: "ws-local",
    name: "My Workspace",
    handle: "my-workspace",
    avatar: null,
    role: "owner",
    memberCount: 1,
    visibility: "private",
    credits: defaultCredits(),
  };
}

/** The user's workspaces. Seeds the personal workspace on first access. */
export function getSessionWorkspaces(): Workspace[] {
  const list = read();
  if (list.length === 0) {
    const seed = [personalWorkspace()];
    write(seed);
    return seed;
  }
  return list;
}

export function getSessionWorkspace(id: string): Workspace | null {
  return getSessionWorkspaces().find((w) => w.id === id) ?? null;
}

/** Create a workspace locally (the creator is its owner) and persist it. */
export function addSessionWorkspace(name: string): Workspace {
  const trimmed = name.trim();
  const workspace: Workspace = {
    id: uuid(),
    name: trimmed,
    handle: slugify(trimmed) || "workspace",
    avatar: null,
    role: "owner",
    memberCount: 1,
    visibility: "private",
    credits: defaultCredits(),
  };
  write([...getSessionWorkspaces(), workspace]);
  return workspace;
}
