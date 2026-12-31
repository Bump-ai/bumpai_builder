export const RUNNER_STATES = [
  'PROVISIONING',
  'WARMING',
  'READY',
  'CLAIMING',
  'RESTORING',
  'ACTIVE',
  'IDLE',
  'DRAINING',
  'FAILED',
  'TERMINATED'
] as const;

export type RunnerState = (typeof RUNNER_STATES)[number];
export type RunnerEnvironment = 'dev' | 'prod';
export type RunnerType = 'vite' | 'mobile';
export type RunnerPoolClass = 'stable' | 'burst';

export const RUNNER_REQUEST_STATES = [
  'QUEUED',
  'ALLOCATING',
  'READY',
  'FAILED',
  'CANCELLED'
] as const;

export type RunnerRequestState = (typeof RUNNER_REQUEST_STATES)[number];

const LEGAL_TRANSITIONS: Readonly<Record<RunnerState, readonly RunnerState[]>> = {
  PROVISIONING: ['WARMING', 'FAILED', 'DRAINING'],
  WARMING: ['READY', 'FAILED', 'DRAINING'],
  READY: ['CLAIMING', 'FAILED', 'DRAINING'],
  CLAIMING: ['RESTORING', 'FAILED', 'DRAINING'],
  RESTORING: ['ACTIVE', 'FAILED', 'DRAINING'],
  ACTIVE: ['CLAIMING', 'IDLE', 'FAILED', 'DRAINING'],
  IDLE: ['CLAIMING', 'ACTIVE', 'FAILED', 'DRAINING'],
  DRAINING: ['FAILED', 'TERMINATED'],
  FAILED: ['DRAINING', 'TERMINATED'],
  TERMINATED: []
};

export function canTransitionRunner(from: RunnerState, to: RunnerState): boolean {
  return LEGAL_TRANSITIONS[from].includes(to);
}

export function assertRunnerTransition(from: RunnerState, to: RunnerState): void {
  if (!canTransitionRunner(from, to)) {
    throw new Error(`Illegal runner transition: ${from} -> ${to}`);
  }
}

export interface CapacityRunner {
  state: RunnerState;
  projectId?: unknown;
  poolClass?: RunnerPoolClass;
  /** FAILED rows count until the create reservation and all K8s resources are gone. */
  capacityReservationActive?: boolean;
}

export interface DevCapacityResult {
  projectCapacity: number;
  desiredReady: number;
  warmSupply: number;
  capacityUsed: number;
  toCreate: number;
  capacityAvailable: number;
}

const PROJECT_CAPACITY_STATES = new Set<RunnerState>([
  'CLAIMING',
  'RESTORING',
  'ACTIVE',
  'IDLE',
  'DRAINING'
]);

export function consumesRunnerCapacity(runner: CapacityRunner): boolean {
  if (runner.state === 'TERMINATED') return false;
  if (runner.state === 'FAILED') return runner.capacityReservationActive !== false;
  return true;
}

/** Fill paid-for stable capacity first, even when older projects occupy burst nodes. */
export function planProductionWarmPool(runners: readonly CapacityRunner[], capacity: DevCapacityResult) {
  const stableUsed = runners.filter(runner => runner.poolClass !== 'burst' && consumesRunnerCapacity(runner)).length;
  const stableSpace = Math.max(0, 20 - stableUsed);
  // At equilibrium a spare burst pod could pin a node indefinitely. Prepare one
  // replacement and wait for readiness before shrinking only unassigned pods.
  const replaceSpare = stableSpace > 0 && capacity.capacityAvailable > 0 &&
    capacity.warmSupply === capacity.desiredReady &&
    runners.some(runner => runner.poolClass === 'burst' && runner.state === 'READY' && !runner.projectId);
  const toCreate = capacity.toCreate || Number(replaceSpare);
  return { ...capacity, toCreate, stableToCreate: Math.min(stableSpace, toCreate) };
}

export function calculateDevCapacity(
  runners: readonly CapacityRunner[],
  warmTarget = 5,
  hardLimit = 10
): DevCapacityResult {
  if (!Number.isInteger(warmTarget) || !Number.isInteger(hardLimit) || warmTarget < 0 || hardLimit < 1) {
    throw new Error('Runner capacity limits must be positive integers');
  }

  const projectCapacity = runners.filter((runner) => PROJECT_CAPACITY_STATES.has(runner.state)).length;
  const desiredReady = Math.min(warmTarget, Math.max(0, hardLimit - projectCapacity));
  const warmSupply = runners.filter((runner) =>
    runner.state === 'PROVISIONING' ||
    runner.state === 'WARMING' ||
    (runner.state === 'READY' && !runner.projectId)
  ).length;
  const capacityUsed = runners.filter(consumesRunnerCapacity).length;
  const capacityAvailable = Math.max(0, hardLimit - capacityUsed);
  const toCreate = Math.min(Math.max(0, desiredReady - warmSupply), capacityAvailable);

  return { projectCapacity, desiredReady, warmSupply, capacityUsed, toCreate, capacityAvailable };
}

export interface ShrinkCandidate {
  runnerId: string;
  poolClass?: RunnerPoolClass;
  state: RunnerState;
  projectId?: unknown;
  runnerRequestId?: unknown;
  readyAt?: Date | null;
  imageDigest: string;
  templateVersion: string;
  templateDigest: string;
}

export interface RunnerCompatibility {
  imageDigest: string;
  templateVersion: string;
  templateDigest: string;
}

export function selectReadyRunnersToShrink(
  runners: readonly ShrinkCandidate[],
  count: number,
  compatibility?: RunnerCompatibility,
  preferBurst = false
): ShrinkCandidate[] {
  if (!Number.isInteger(count) || count < 0) throw new Error('Shrink count must be a non-negative integer');

  return runners
    .filter((runner) =>
      runner.state === 'READY' &&
      !runner.projectId &&
      !runner.runnerRequestId &&
      (!compatibility || (
        runner.imageDigest === compatibility.imageDigest &&
        runner.templateVersion === compatibility.templateVersion &&
        runner.templateDigest === compatibility.templateDigest
      ))
    )
    .sort((left, right) => {
      if (preferBurst && (left.poolClass === 'burst') !== (right.poolClass === 'burst')) {
        return left.poolClass === 'burst' ? -1 : 1;
      }
      const leftTime = left.readyAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const rightTime = right.readyAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      return leftTime - rightTime || left.runnerId.localeCompare(right.runnerId);
    })
    .slice(0, count);
}
