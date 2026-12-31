import type { ChatMessage, Checkpoint } from "@/types";

/**
 * Session-scoped, per-project chat transcript + checkpoints, used ONLY with no
 * backend connected. Holds the user's own messages and a checkpoint per build
 * they initiate — nothing is seeded. Lets the chat + checkpoint-restore showcase
 * work locally; with a backend these come from the agent session instead.
 */
function now() {
  return new Date().toISOString();
}

function read<T>(key: string): T[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(window.sessionStorage.getItem(key) ?? "[]") as T[];
  } catch {
    return [];
  }
}

function write<T>(key: string, value: T[]) {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(key, JSON.stringify(value));
}

const msgKey = (projectId: string) => `bump_chat_${projectId}`;
const cpKey = (projectId: string) => `bump_checkpoints_${projectId}`;

// ── Messages ────────────────────────────────────────────────────────────
export function getSessionMessages(projectId: string): ChatMessage[] {
  return read<ChatMessage>(msgKey(projectId));
}

export function addSessionMessage(projectId: string, message: ChatMessage): void {
  write(msgKey(projectId), [...read<ChatMessage>(msgKey(projectId)), message]);
}

export function clearSessionMessages(projectId: string): void {
  write<ChatMessage>(msgKey(projectId), []);
}

// ── Checkpoints ─────────────────────────────────────────────────────────
export function getSessionCheckpoints(projectId: string): Checkpoint[] {
  return read<Checkpoint>(cpKey(projectId));
}

export function addSessionCheckpoint(projectId: string, title: string): Checkpoint {
  const cp: Checkpoint = {
    id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `cp-${Date.now()}`,
    title,
    createdAt: now(),
  };
  write(cpKey(projectId), [cp, ...read<Checkpoint>(cpKey(projectId))]);
  return cp;
}

export function removeSessionCheckpoint(projectId: string, id: string): void {
  write(cpKey(projectId), read<Checkpoint>(cpKey(projectId)).filter((c) => c.id !== id));
}
