import './preflight.js';
import { connectDB, closeDB } from '../services/db.js';
import { localRunnerRuntime } from './runnerRuntime.js';

async function main() {
  try {
    await connectDB();
    await localRunnerRuntime.stopAll();
  } finally {
    await closeDB();
  }
}
main().then(() => process.exit(0)).catch(error => { console.error(error); process.exit(1); });
