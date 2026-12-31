import mongoose, { type ClientSession } from 'mongoose';
import RunnerAdmission from '../../models/RunnerAdmission.mongoose.js';
import RunnerRequest from '../../models/RunnerRequest.mongoose.js';
import type { RunnerEnvironment } from './RunnerTypes.js';

export const BUILD_REQUEST_PRIORITY = 200;

export const RUNNER_QUEUE_LIMIT: Readonly<Record<RunnerEnvironment, number>> = {
  dev: 50,
  prod: 250
};

export async function ensureRunnerAdmission(environment: RunnerEnvironment): Promise<void> {
  const hardLimit = RUNNER_QUEUE_LIMIT[environment];
  const ledger = await RunnerAdmission.findOneAndUpdate(
    { environment },
    { $setOnInsert: { environment, admitted: 0, hardLimit } },
    { upsert: true, new: true, runValidators: true }
  );
  if (ledger.hardLimit !== hardLimit) throw new Error(`Runner queue ledger limit mismatch for ${environment}`);
}

export async function reserveRunnerAdmission(
  environment: RunnerEnvironment,
  session: ClientSession,
  build: boolean
): Promise<boolean> {
  const hardLimit = RUNNER_QUEUE_LIMIT[environment];
  const admissionLimit = environment === 'prod' && !build ? hardLimit - 100 : hardLimit;
  const ledger = await RunnerAdmission.findOneAndUpdate(
    { environment, hardLimit, admitted: { $lt: admissionLimit } },
    { $inc: { admitted: 1 } },
    { new: true, runValidators: true, session }
  );
  return Boolean(ledger);
}

export async function releaseRunnerAdmission(
  environment: RunnerEnvironment,
  session: ClientSession
): Promise<void> {
  const result = await RunnerAdmission.updateOne(
    { environment, hardLimit: RUNNER_QUEUE_LIMIT[environment], admitted: { $gt: 0 } },
    { $inc: { admitted: -1 } },
    { session }
  );
  if (result.modifiedCount !== 1) throw new Error(`Runner queue admission ledger underflow for ${environment}`);
}

/** Corrects TTL/manual-removal drift while preserving transaction conflicts with concurrent admissions. */
export async function reconcileRunnerAdmission(environment: RunnerEnvironment): Promise<number> {
  await ensureRunnerAdmission(environment);
  const hardLimit = RUNNER_QUEUE_LIMIT[environment];
  const session = await mongoose.startSession();
  let queued = 0;
  try {
    await session.withTransaction(async () => {
      queued = await RunnerRequest.countDocuments({ environment, state: 'QUEUED' }).session(session);
      if (queued > hardLimit) throw new Error(`Runner queue invariant violated for ${environment}: ${queued}/${hardLimit}`);
      const result = await RunnerAdmission.updateOne(
        { environment, hardLimit },
        { $set: { admitted: queued, reconciledAt: new Date() } },
        { session }
      );
      if (result.matchedCount !== 1) throw new Error(`Runner queue ledger is unavailable for ${environment}`);
    });
  } finally {
    await session.endSession();
  }
  return queued;
}
