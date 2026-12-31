import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import mongoose from 'mongoose';
import { getSavedRunCreditValueUsd, platformCreditValueUsd } from '../billing/runCreditValue.js';
import CreditReservation from '../models/CreditReservation.mongoose.js';
import BuilderRunRevision from '../models/BuilderRunRevision.mongoose.js';

test('platform credit value uses the whole run total and its original rate', () => {
  assert.equal(platformCreditValueUsd(6.07, 0.05)?.toFixed(4), '0.3035');
  assert.equal(platformCreditValueUsd(6.07, 0.01)?.toFixed(4), '0.0607');
  assert.equal(platformCreditValueUsd(0, 0.05), 0);
  assert.equal(platformCreditValueUsd(4), undefined);
});

const port = process.env.BILLING_TEST_MONGO_PORT;
test('run history replaces the old paid-only amount once, preserves the result, and excludes BYOK', { skip: !port }, async () => {
  assert.match(port!, /^\d{1,5}$/);
  await mongoose.connect('mongodb://127.0.0.1:' + port + '/run_credit_value_' + randomUUID().replaceAll('-', '') + '?directConnection=true');
  try {
    const projectId = new mongoose.Types.ObjectId();
    const workspaceId = new mongoose.Types.ObjectId();
    const base = { projectId: String(new mongoose.Types.ObjectId()), sessionId: String(new mongoose.Types.ObjectId()),
      startedAt: new Date(), finishedAt: new Date(), creditsUsed: 6.07, outcome: 'completed' };
    const reservation = { projectId, workspaceId, memberId: 'fixture-member', amount: 5, status: 'settled' as const, expiresAt: new Date() };
    await CreditReservation.create({ ...reservation, requestId: 'platform', revenueUsdPerCredit: 0.05 });
    await CreditReservation.create({ ...reservation, requestId: 'legacy', revenueUsdPerCredit: 0.01 });
    await CreditReservation.create({ ...reservation, requestId: 'unpriced' });
    await BuilderRunRevision.collection.insertMany([
      { ...base, requestId: 'platform', creditValueUsd: 0 },
      { ...base, requestId: 'legacy' },
      { ...base, requestId: 'unpriced' },
      { ...base, requestId: 'byok-old', creditValueUsd: 0.24 },
      { ...base, requestId: 'byok-new', platformCreditValueUsd: null },
      { ...base, requestId: 'direct-edit', creditsUsed: 0 },
      { ...base, requestId: 'new-platform', platformCreditValueUsd: 0.25 },
    ]);
    const load = async (requestId: string) => {
      const run = await BuilderRunRevision.findOne({ requestId }).lean();
      assert.ok(run);
      return run;
    };
    const run = await load('platform');
    const concurrent = await Promise.all([
      getSavedRunCreditValueUsd(projectId, run), getSavedRunCreditValueUsd(projectId, run),
    ]);
    assert.deepEqual(concurrent.map(value => value?.toFixed(4)), ['0.3035', '0.3035']);
    await CreditReservation.updateOne({ requestId: 'platform' }, { $set: { revenueUsdPerCredit: 0.15 } });
    assert.equal((await getSavedRunCreditValueUsd(projectId, await load('platform')))?.toFixed(4), '0.3035');
    assert.equal((await getSavedRunCreditValueUsd(projectId, await load('legacy')))?.toFixed(4), '0.0607');
    assert.equal(await getSavedRunCreditValueUsd(projectId, await load('new-platform')), 0.25);
    for (const requestId of ['unpriced', 'byok-old', 'byok-new', 'direct-edit']) {
      assert.equal(await getSavedRunCreditValueUsd(projectId, await load(requestId)), undefined, requestId);
    }
  } finally {
    await mongoose.disconnect();
  }
});
