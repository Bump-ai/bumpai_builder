export const SERVER_SHUTDOWN_ABORT_REASON = 'server_shutdown';

/** Process-owned work must finish its finalizers before shared stores close. */
export class GenerationLifecycle {
  private stopping = false;
  private readonly pending = new Set<Promise<unknown>>();

  isStopping(): boolean { return this.stopping; }

  beginShutdown(controllers: Iterable<AbortController> = []): void {
    this.stopping = true;
    for (const controller of controllers) controller.abort(SERVER_SHUTDOWN_ABORT_REASON);
  }

  track<T>(task: Promise<T>): Promise<T> {
    this.pending.add(task);
    void task.then(() => this.pending.delete(task), () => this.pending.delete(task));
    return task;
  }

  async drain(timeoutMs: number): Promise<boolean> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.allSettled([...this.pending]).then(() => this.pending.size === 0),
        new Promise<boolean>(resolve => { timeout = setTimeout(() => resolve(false), timeoutMs); }),
      ]);
    } finally { clearTimeout(timeout); }
  }
}

const lifecycle = new GenerationLifecycle();
let draining = false;
export const beginGenerationDrain = () => { draining = true; };
export const isGenerationAdmissionClosed = () => draining || lifecycle.isStopping();
export const isGenerationShutdownStarted = () => lifecycle.isStopping();
export const beginGenerationShutdown = (controllers: Iterable<AbortController> = []) => lifecycle.beginShutdown(controllers);
export const trackGeneration = <T>(task: Promise<T>): Promise<T> => lifecycle.track(task);
export const waitForGenerations = (timeoutMs = 20_000): Promise<boolean> => lifecycle.drain(timeoutMs);
export const isServerShutdownAbort = (signal: AbortSignal): boolean => signal.aborted && signal.reason === SERVER_SHUTDOWN_ABORT_REASON;
