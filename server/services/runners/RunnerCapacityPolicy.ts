import RunnerCapacity from '../../models/RunnerCapacity.mongoose.js';
import RunnerInstance from '../../models/RunnerInstance.mongoose.js';
import RunnerRequest from '../../models/RunnerRequest.mongoose.js';
import { BUILD_REQUEST_PRIORITY } from './RunnerAdmissionPolicy.js';
import { calculateDevCapacity, planProductionWarmPool, type RunnerEnvironment } from './RunnerTypes.js';

export interface RunnerCapacityConfig {
  hardLimit: number;
  warmTarget: number;
  activeAdmissionLimit: number;
  editorAdmissionLimit: number;
  provisionConcurrency: number;
}

export const RUNNER_CAPACITY_CONFIG: Readonly<Record<RunnerEnvironment, RunnerCapacityConfig>> = {
  dev: { hardLimit: 10, warmTarget: 2, activeAdmissionLimit: 10, editorAdmissionLimit: 10, provisionConcurrency: 2 },
  prod: { hardLimit: 220, warmTarget: 10, activeAdmissionLimit: 140, editorAdmissionLimit: 40, provisionConcurrency: 8 }
};

export async function ensureCapacityLedger(environment: RunnerEnvironment): Promise<void> {
  const config = RUNNER_CAPACITY_CONFIG[environment];
  const ledger = await RunnerCapacity.findOneAndUpdate(
    { environment },
    { $setOnInsert: { environment, used: 0, hardLimit: config.hardLimit, reconciliationGeneration: 0 } },
    { upsert: true, new: true, runValidators: true }
  );
  if (ledger.hardLimit !== config.hardLimit) {
    throw new Error(`Runner capacity ledger limit mismatch for ${environment}`);
  }
}

/** Atomically reserves one slot before any Kubernetes create call. */
export async function reserveRunnerCapacity(environment: RunnerEnvironment): Promise<boolean> {
  await ensureCapacityLedger(environment);
  const config = RUNNER_CAPACITY_CONFIG[environment];
  const reserved = await RunnerCapacity.findOneAndUpdate(
    { environment, hardLimit: config.hardLimit, used: { $lt: config.hardLimit } },
    { $inc: { used: 1 } },
    { new: true, runValidators: true }
  );
  return Boolean(reserved);
}

export async function releaseRunnerCapacity(environment: RunnerEnvironment): Promise<void> {
  const released = await RunnerCapacity.updateOne(
    { environment, used: { $gt: 0 } },
    { $inc: { used: -1 } }
  );
  if (released.modifiedCount !== 1) throw new Error(`Runner capacity ledger underflow for ${environment}`);
}

/** Run only from the elected leader's single-flight full reconciliation. */
export async function reconcileCapacityLedger(environment: RunnerEnvironment): Promise<number> {
  const config = RUNNER_CAPACITY_CONFIG[environment];
  const used = await RunnerInstance.countDocuments({
    environment,
    $or: [
      { state: { $in: ['PROVISIONING', 'WARMING', 'READY', 'CLAIMING', 'RESTORING', 'ACTIVE', 'IDLE', 'DRAINING'] } },
      { state: 'FAILED', capacityReservationActive: true }
    ]
  });
  if (used > config.hardLimit) throw new Error(`Runner capacity invariant violated for ${environment}: ${used}/${config.hardLimit}`);

  await RunnerCapacity.updateOne(
    { environment, hardLimit: config.hardLimit },
    { $set: { used, reconciledAt: new Date() }, $inc: { reconciliationGeneration: 1 } }
  );
  return used;
}

export async function getCapacitySnapshot(environment: RunnerEnvironment) {
  const config = RUNNER_CAPACITY_CONFIG[environment];
  const runners = await RunnerInstance.find({ environment, state: { $ne: 'TERMINATED' } })
    .select('state projectId claimedForBuild capacityReservationActive poolClass')
    .lean();

  const capacity = calculateDevCapacity(runners, config.warmTarget, config.hardLimit);
  if (environment !== 'prod') return { ...capacity, stableToCreate: capacity.toCreate };
  const free = Math.max(0, config.activeAdmissionLimit - capacity.projectCapacity);
  if (!free) return planProductionWarmPool(runners, capacity);
  const editorClaims = runners.filter(r => r.projectId && r.state !== 'FAILED' && !r.claimedForBuild).length;
  const editorsAvailable = Math.max(0, config.editorAdmissionLimit - editorClaims);
  const queued = await RunnerRequest.find({ environment, state: 'QUEUED', assignedRunnerId: { $exists: false } })
    .sort({ priority: -1, queuedAt: 1 }).limit(Math.min(free, config.provisionConcurrency * 3))
    .select('priority').lean();
  const builds = queued.filter(r => r.priority >= BUILD_REQUEST_PRIORITY).length;
  const additional = builds + Math.min(editorsAvailable, queued.length - builds);
  return planProductionWarmPool(runners, calculateDevCapacity(runners, config.warmTarget + additional, config.hardLimit));
}
