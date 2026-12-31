import type { BuilderRunnerStatus } from '../../types/builder.js';

const RUNNER_STATES: readonly BuilderRunnerStatus[] = [
  'none',
  'queued',
  'allocating',
  'restoring',
  'active',
  'idle',
  'draining',
  'failed',
];

/**
 * RunnerRequest uses READY after an ACTIVE runner is assigned. The Builder UI
 * consumes runner lifecycle states, so normalize that request-only state at
 * the wire boundary instead of treating a healthy reconnect as a failure.
 */
export function normalizeBuilderRunnerStatus(value: unknown): BuilderRunnerStatus {
  const state = typeof value === 'string' ? value.toLowerCase() : 'failed';
  if (state === 'ready') return 'active';
  return RUNNER_STATES.includes(state as BuilderRunnerStatus)
    ? state as BuilderRunnerStatus
    : 'failed';
}
