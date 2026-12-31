import { spawnSync } from 'node:child_process';
import { localEnvironment, compose, run, waitFor } from './local-env.mjs';
import { prepareLocalTemplateContext } from './local-template.mjs';

const env = localEnvironment();
const template = await prepareLocalTemplateContext();
if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
  throw new Error('Start a Docker engine (Docker Desktop, Colima, or native Docker in WSL2), then run npm run local:setup again.');
}
await compose(['up', '-d', '--wait'], env);
await compose(['exec', '-T', 'mongo', 'mongosh', '--quiet', '--eval',
  'try { rs.status(); } catch (e) { if (e.code !== 94) throw e; rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]}); } void 0;'], env);
await compose(['exec', '-T', 'mongo', 'mongosh', '--quiet', '--eval',
  'for (let i=0;i<60;i++) { if (db.hello().isWritablePrimary) quit(0); sleep(500); } quit(1);'], env);
await waitFor(`${env.STORAGE_EMULATOR_HOST}/storage/v1/b`);
// The runner installs its locked project dependencies inside Linux using the
// starter's declared package manager. No host-side template install is needed.
await run(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/local/seed-storage.ts'], env);
await run(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/local/seed.ts'], env);
if (!process.argv.includes('--skip-runner')) {
  await run('docker', ['build', '--build-context', `runner_template=${template.context}`, '-f', 'Dockerfile.local-runner', '-t', env.BUMP_LOCAL_RUNNER_IMAGE, '.'], env);
}
console.log('\nLocal setup ready. Run npm run dev:local.');
console.log('Dummy accounts: owner@bump.local, editor@bump.local, viewer@bump.local');
console.log('Password for these local accounts: BumpLocal123!');
