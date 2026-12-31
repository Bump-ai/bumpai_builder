import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Workspace from '../models/Workspace.mongoose.js';
import Member from '../models/WorkspaceMember.mongoose.js';
import Subscription from '../models/WorkspaceSubscription.mongoose.js';
import Transaction from '../models/CreditTransaction.mongoose.js';
import CreditGrant from '../models/CreditGrant.mongoose.js';
import { ensureDailyCredits, grantCredits, reserveCredits, extendBuildReservation, settleCreditReservation } from '../billing/creditService.js';
import { findBillingTier } from '../billing/catalog.js';

test('Free grants 7 daily credits after the 20-credit signup-day grant', async (t) => {
  const workspaceId = new mongoose.Types.ObjectId();
  const welcome = new CreditGrant({ source: 'bonus', amount: 20 });
  let signupDay = true;
  t.mock.method(CreditGrant, 'exists', async () => true);
  t.mock.method(CreditGrant, 'findOne', async () => signupDay ? welcome : null);
  const create = t.mock.method(CreditGrant, 'create', async (grant: object) => new CreditGrant(grant));
  t.mock.method(Transaction, 'create', async () => undefined);
  t.mock.method(Workspace, 'findByIdAndUpdate', async () => undefined);

  assert.equal(await ensureDailyCredits(workspaceId), welcome);
  assert.equal(create.mock.callCount(), 0);
  signupDay = false;
  const daily = await ensureDailyCredits(workspaceId);
  assert.equal(daily?.amount, 7);
  assert.equal(daily?.source, 'daily');
  assert.match(daily?.grantKey ?? '', /^daily:[a-f0-9]{24}:\d{4}-\d{2}-\d{2}$/);
  for (const allowance of [7, 10, 20]) assert.equal(findBillingTier('free', allowance)?.credits, 7);
  assert.equal(findBillingTier('free', 100), null);
});

// Opt in with the port of a local transaction-capable MongoDB test instance.
const port = process.env.BILLING_TEST_MONGO_PORT;
test('parallel holds respect caps and retried settlement consumes fractional credits exactly once', { skip: !port }, async () => {
  assert.match(port!, /^\d{1,5}$/);
  await mongoose.connect('mongodb://127.0.0.1:' + port + '/billing_test_' + randomUUID().replaceAll('-', '') +
    '?directConnection=true');
  try {
    const id = new mongoose.Types.ObjectId();
    const memberId = 'billing-test';
    await Workspace.collection.insertOne({ _id: id, handle: memberId, name: 'Billing test',
      creditsBalance: 0, creditsConsumed: 0, reservedCredits: 0, creditLimit: 40 });
    await Member.create({ workspaceId: id, userId: memberId, role: 'owner', creditLimit: 35.75 });
    await Subscription.collection.insertOne({ workspaceId: id, planId: 'team' });
    await grantCredits({ workspaceId: id, amount: 13, source: 'bonus', grantKey: 'small' });
    await grantCredits({ workspaceId: id, amount: 47, source: 'bonus', grantKey: 'large' });
    const projectId = new mongoose.Types.ObjectId();
    for (const requestId of ['a', 'b']) {
      const reserved = await reserveCredits({ requestId, workspaceId: id, memberId, projectId });
      assert.equal(reserved.revenueUsdPerCredit, 0.05);
    }
    await grantCredits({ workspaceId: id, amount: 1, source: 'promotion', grantKey: 'legacy-promotion' });
    const legacy = await reserveCredits({ requestId: 'old', workspaceId: id, memberId, projectId });
    assert.equal(legacy.revenueUsdPerCredit, 0.01);
    await settleCreditReservation({ requestId: 'old', actualCredits: 0, estimatedCostUsd: 0, model: 'fixture' });
    const holds = await Promise.allSettled(['a', 'b'].map(request => extendBuildReservation(request, 25)));
    assert.equal(holds.filter(h => h.status === 'fulfilled').length, 1);
    const winner = holds[0].status === 'fulfilled' ? 'a' : 'b';
    const loser = winner === 'a' ? 'b' : 'a';
    const charge = { requestId: winner, actualCredits: 30.75, estimatedCostUsd: 0.27, model: 'gemini-3.8-flash' };
    await Promise.all([settleCreditReservation(charge), settleCreditReservation(charge)]);
    const capped = await settleCreditReservation({ ...charge, requestId: loser, actualCredits: 13 });
    assert.equal(capped?.actualCredits, 5);
    assert.equal(capped?.requestedCredits, 13);
    const ws = await Workspace.findById(id);
    assert.equal(ws?.creditsBalance, 25.25);
    assert.equal(ws?.creditsConsumed, 35.75);
    assert.equal(ws?.reservedCredits, 0);
    const debits = await Transaction.find({ requestId: winner, type: 'consume' });
    assert.equal(debits.reduce((n, t) => n - t.amount, 0), 30.75);
    assert.equal(debits.reduce((n, t) => n + (t.estimatedCostUsd ?? 0), 0), 0.27);
  } finally {
    await mongoose.disconnect();
  }
});
