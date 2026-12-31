import RunnerInstance from '../../models/RunnerInstance.mongoose.js';
import RunnerRequest from '../../models/RunnerRequest.mongoose.js';
import RunnerCapacity from '../../models/RunnerCapacity.mongoose.js';
import RunnerAdmission from '../../models/RunnerAdmission.mongoose.js';

export async function ensureRunnerIndexes(): Promise<void> {
  await Promise.all([
    RunnerInstance.createIndexes(),
    RunnerRequest.createIndexes(),
    RunnerCapacity.createIndexes(),
    RunnerAdmission.createIndexes()
  ]);
}
