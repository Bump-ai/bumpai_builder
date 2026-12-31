import 'dotenv/config';
import './preflight.js';
import mongoose from 'mongoose';
import { pathToFileURL } from 'node:url';
import { assertLocalConfiguration, isLocalMode } from './config.js';
import { LOCAL_USERS } from './auth.js';
import { Profile } from '../models/Profile.mongoose.js';
import Workspace from '../models/Workspace.mongoose.js';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import WorkspaceSubscription from '../models/WorkspaceSubscription.mongoose.js';
import { AppTemplate } from '../models/AppTemplate.mongoose.js';
import { grantCredits } from '../billing/creditService.js';
import { connectDB, closeDB } from '../services/db.js';

export const LOCAL_WORKSPACE_ID = '000000000000000000000101';
export const LOCAL_TEMPLATE_ID = '000000000000000000000201';

export async function seedLocalData() {
  if (!isLocalMode()) throw new Error('The local seed requires BUMP_LOCAL_MODE=true');
  assertLocalConfiguration();
  await connectDB();
  const workspaceId = new mongoose.Types.ObjectId(LOCAL_WORKSPACE_ID);
  // Rerunning the seed preserves projects, consumption and current balances.
  await Workspace.updateOne({ _id: workspaceId }, { $setOnInsert: {
    name: 'Local Workspace', handle: 'bump-local', creditsBalance: 0,
    creditsConsumed: 0, reservedCredits: 0, publishAccessLevel: 'owner',
  } }, { upsert: true });
  for (const user of LOCAL_USERS) {
    await Profile.updateOne({ auth0Id: user.sub }, { $setOnInsert: {
      auth0Id: user.sub, email: user.email, name: user.name,
      username: `local-${user.role}`, role: 'user',
    } }, { upsert: true });
    await WorkspaceMember.updateOne({ workspaceId, userId: user.sub }, { $setOnInsert: {
      workspaceId, userId: user.sub, role: user.role, creditsConsumed: 0, reservedCredits: 0,
    } }, { upsert: true });
  }
  await WorkspaceSubscription.updateOne({ workspaceId }, { $setOnInsert: {
    workspaceId, planId: 'team', status: 'active', creditAllowance: 10000,
    periodStart: new Date('2026-01-01'), periodEnd: new Date('2099-01-01'),
  } }, { upsert: true });
  await grantCredits({ workspaceId, source: 'bonus', amount: 10000,
    grantKey: 'local-seed-v1', metadata: { reason: 'Local development fixtures' } });
  await AppTemplate.updateOne({ _id: LOCAL_TEMPLATE_ID }, { $setOnInsert: {
    name: 'React + Vite', iconName: 'Code2', iconColor: '#2563eb',
    prompt: 'Build a responsive React application using TypeScript, Vite, and Tailwind CSS.', isActive: true,
  } }, { upsert: true });
  console.log('[LocalSeed] Workspace, three permission-scoped accounts, template and credit ledger ready.');
  return { workspaceId: LOCAL_WORKSPACE_ID, templateId: LOCAL_TEMPLATE_ID, users: LOCAL_USERS };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  seedLocalData().then(() => closeDB()).catch(async (error) => {
    console.error('[LocalSeed]', error);
    await closeDB();
    process.exitCode = 1;
  });
}
