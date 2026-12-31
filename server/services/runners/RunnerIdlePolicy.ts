export const RUNNER_DISCONNECT_GRACE_MS = 10 * 60_000;
export const RUNNER_PROMPT_IDLE_MS = 30 * 60_000;

/** Heartbeats never reset the prompt deadline. Running work always wins. */
export function runnerIdleReason(input: {
  now: number;
  presence: number;
  work: number;
  idleSince?: Date | null;
  wakeAt: Date;
  lastPromptAt?: Date | null;
  lastGenerationActivityAt?: Date | null;
  disconnectMs?: number;
  promptIdleMs?: number;
}): 'no-editors' | 'prompt-inactive' | null {
  if (input.work > 0) return null;
  const idleStart = Math.max(input.wakeAt.getTime(), input.lastGenerationActivityAt?.getTime() || 0);
  const promptAt = Math.max(idleStart, input.lastPromptAt?.getTime() || 0);
  if (input.now - promptAt >= (input.promptIdleMs ?? RUNNER_PROMPT_IDLE_MS)) return 'prompt-inactive';
  if (input.presence === 0 && input.idleSince &&
      input.now - Math.max(idleStart, input.idleSince.getTime()) >= (input.disconnectMs ?? RUNNER_DISCONNECT_GRACE_MS)) return 'no-editors';
  return null;
}
