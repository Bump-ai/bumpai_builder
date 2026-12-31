// A restore can take five minutes plus verification. Measure progress within
// a scan so a busy controller is not restarted simply for processing many runners.
export const RECONCILE_STALL_TIMEOUT_MS = 10 * 60_000;

export class RunnerControllerHealth {
  private leading = false;
  private running = false;
  private lastProgressAt = 0;
  private failingSince?: number;

  constructor(private readonly timeoutMs = RECONCILE_STALL_TIMEOUT_MS) {}

  setLeader(value: boolean, now = Date.now()): void {
    if (value && !this.leading) {
      if (!this.running) this.lastProgressAt = now;
      this.failingSince = undefined;
    }
    this.leading = value;
  }

  start(now = Date.now()): void {
    this.running = true;
    this.lastProgressAt = now;
  }

  progress(now = Date.now()): void {
    this.lastProgressAt = now;
  }

  finish(success: boolean, now = Date.now()): void {
    this.running = false;
    this.lastProgressAt = now;
    if (success) this.failingSince = undefined;
    else this.failingSince ??= now;
  }

  isLive(now = Date.now()): boolean {
    // Also detect old work stuck on a standby after leadership was lost.
    return (!this.leading && !this.running) || now - this.lastProgressAt < this.timeoutMs;
  }

  isReady(now = Date.now()): boolean {
    if (!this.isLive(now)) return false;
    if (!this.leading) return true;
    return this.failingSince === undefined || now - this.failingSince < this.timeoutMs;
  }
}
