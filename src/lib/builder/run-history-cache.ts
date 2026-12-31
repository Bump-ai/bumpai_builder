/** Text only, held in memory for this tab. Never store preview tokens or image bytes. */
export class RunHistoryCache<T> {
  private values = new Map<string, { value: T; bytes: number; expires: number }>();
  private pending = new Map<string, Promise<T>>();
  private waiting: Array<() => void> = [];
  private interactiveWaiting: Array<() => void> = [];
  private running = 0;
  private bytes = 0;
  private epoch = 0;
  private scope = "";
  constructor(private maxBytes = 16 * 1024 * 1024, private maxEntries = 24, private ttlMs = 5 * 60_000) {}
  setScope(scope: string) { if (scope !== this.scope) { this.clear(); this.scope = scope; } }
  clear() { this.epoch++; this.values.clear(); this.pending.clear(); this.bytes = 0; }
  peek(key: string): T | undefined {
    const row = this.values.get(key);
    if (!row) return;
    if (row.expires <= Date.now()) { this.values.delete(key); this.bytes -= row.bytes; return; }
    this.values.delete(key); this.values.set(key, row);
    return row.value;
  }
  get(key: string, load: () => Promise<T>, interactive = false): Promise<T> {
    const cached = this.peek(key);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const epoch = this.epoch;
    const task = new Promise<T>((resolve, reject) => {
      const start = () => {
        this.running++;
        void (async () => {
          if (epoch !== this.epoch) throw new Error("The signed-in account changed.");
          const value = await load();
          if (epoch !== this.epoch) throw new Error("The signed-in account changed.");
          const bytes = JSON.stringify(value).length * 2;
          if (bytes <= this.maxBytes) {
            this.values.set(key, { value, bytes, expires: Date.now() + this.ttlMs }); this.bytes += bytes;
            while (this.bytes > this.maxBytes || this.values.size > this.maxEntries) {
              const oldest = this.values.keys().next().value!;
              this.bytes -= this.values.get(oldest)!.bytes; this.values.delete(oldest);
            }
          }
          return value;
        })().then(resolve, reject).finally(() => {
          if (epoch === this.epoch) this.pending.delete(key);
          this.running--;
          (this.interactiveWaiting.shift() ?? this.waiting.shift())?.();
        });
      };
      if (this.running < 2) start();
      else (interactive ? this.interactiveWaiting : this.waiting).push(start);
    });
    this.pending.set(key, task);
    return task;
  }
}

export const runHistoryCache = new RunHistoryCache<unknown>();

export function runCacheScope(token: string | null): string | undefined {
  if (!token) return;
  try {
    const payload = JSON.parse(atob(token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/")));
    if (typeof payload.sub !== "string" || typeof payload.exp !== "number" || payload.exp * 1000 <= Date.now()) return;
    return JSON.stringify([payload.iss || "", payload.sub]);
  } catch { return; }
}
