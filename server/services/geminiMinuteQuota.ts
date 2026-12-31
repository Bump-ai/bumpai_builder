import { setTimeout as sleep } from 'node:timers/promises';

interface GoogleQuotaDetail {
  '@type'?: string;
  retryDelay?: string;
  violations?: { quotaId?: string }[];
}

/** A rejected HTTP request with Google's explicit per-minute quota and reset hint. */
export function geminiMinuteRetryMs(error: unknown): number | null {
  if (!(error instanceof Error)) return null;
  const { status, errorDetails } = error as Error & { status?: number; errorDetails?: GoogleQuotaDetail[] };
  if (status !== 429 || !Array.isArray(errorDetails)) return null;
  const violations = errorDetails.filter(d => d?.['@type'] === 'type.googleapis.com/google.rpc.QuotaFailure')
    .flatMap(d => d.violations ?? []);
  if (!violations.length || violations.some(v => !v?.quotaId?.includes('PerMinute'))) return null;
  const hint = errorDetails.find(d => d?.['@type'] === 'type.googleapis.com/google.rpc.RetryInfo')?.retryDelay;
  const reset = typeof hint === 'string' && /^(\d+(?:\.\d+)?)s$/.exec(hint);
  if (!reset) return null;
  // RetryInfo can round seconds down while Google's accompanying text gives the precise reset.
  const precise = /\bretry in (\d+(?:\.\d+)?)s\b/i.exec(error.message);
  return Math.ceil(Math.max(Number(reset[1]), Number(precise?.[1] ?? 0)) * 1000);
}

export async function invokeWithGeminiMinuteRetry<T>(
  invoke: () => Promise<T>,
  signal?: AbortSignal,
  wait = (ms: number, abort?: AbortSignal) => sleep(ms, undefined, { signal: abort }),
): Promise<T> {
  const deadline = Date.now() + 180_000;
  for (let retries = 0; ; retries++) {
    signal?.throwIfAborted();
    try {
      return await invoke();
    } catch (error) {
      const reset = geminiMinuteRetryMs(error);
      if (reset === null || retries >= 5) throw error;
      // Spread waiting builds across the next window while respecting the provider's minimum.
      const delay = Math.max(1000, reset) + Math.ceil(Math.random() * 15_000);
      if (Date.now() + delay > deadline) throw error;
      console.info(`[Gemini] Per-minute quota rejected model call. Retry ${retries + 1} in ${delay}ms.`);
      await wait(delay, signal);
    }
  }
}
