import { AsyncLocalStorage } from 'node:async_hooks';
import { createConfiguration, type ConfigurationOptions } from '@kubernetes/client-node';

const leadership = new AsyncLocalStorage<{ signal: AbortSignal; isCurrent?: () => boolean }>();
export const RUNNER_KUBERNETES_REQUEST_TIMEOUT_MS = 10_000;
export const RUNNER_LEASE_REQUEST_TIMEOUT_MS = 2_000;

// Capture the leadership epoch for the entire async operation. Old work must
// remain cancelled even if this process subsequently becomes leader again.
export function withRunnerLeadership<T>(signal: AbortSignal, work: () => T, isCurrent?: () => boolean): T {
  return leadership.run({ signal, isCurrent }, work);
}

export function assertRunnerLeadership(): void {
  const context = leadership.getStore();
  context?.signal.throwIfAborted();
  if (context?.isCurrent && !context.isCurrent()) throw new Error('Runner controller is not mutation leader');
}

export function runnerRequestSignal(timeoutMs: number, signal = leadership.getStore()?.signal): AbortSignal {
  assertRunnerLeadership();
  signal?.throwIfAborted();
  const deadline = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

export function kubernetesRequestOptions(
  timeoutMs = RUNNER_KUBERNETES_REQUEST_TIMEOUT_MS,
  signal = leadership.getStore()?.signal
): ConfigurationOptions {
  const bounded = runnerRequestSignal(timeoutMs, signal);
  return {
    middlewareMergeStrategy: 'append',
    middleware: createConfiguration({
      promiseMiddleware: [{
        async pre(request) {
          assertRunnerLeadership();
          const existing = request.getSignal();
          const combined = existing ? AbortSignal.any([existing, bounded]) : bounded;
          combined.throwIfAborted();
          request.setSignal(combined);
          return request;
        },
        async post(response) { return response; }
      }]
    }).middleware
  };
}
