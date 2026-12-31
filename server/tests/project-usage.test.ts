import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import mongoose from 'mongoose';
import { getProjectUsage } from '../billing/projectUsage.js';
import Grant from '../models/CreditGrant.mongoose.js';
import Transaction from '../models/CreditTransaction.mongoose.js';
import { TokenUsage } from '../models/TokenUsage.mongoose.js';

const port = process.env.BILLING_TEST_MONGO_PORT;
test('project usage reconciles UTC debit categories and grant funding without charging BYOK tokens', { skip: !port }, async () => {
  assert.match(port!, /^\d{1,5}$/);
  await mongoose.connect(`mongodb://127.0.0.1:${port}/project_usage_${randomUUID().replaceAll('-', '')}?directConnection=true`);
  try {
    const id = () => new mongoose.Types.ObjectId();
    const project = { _id: id(), aiProjectId: id(), workspaceId: id() };
    const base = { workspaceId: project.workspaceId, projectId: project._id };
    const paid = id(), welcome = id(), promo = id(), unrelated = id();
    await Grant.collection.insertMany([
      { _id: paid, workspaceId: base.workspaceId, source: 'monthly', grantKey: 'test-paid' },
      { _id: welcome, workspaceId: base.workspaceId, source: 'bonus', grantKey: `welcome:${base.workspaceId}` },
      { _id: promo, workspaceId: base.workspaceId, source: 'promotion', grantKey: 'test-promo' },
      { _id: unrelated, workspaceId: id(), source: 'daily', grantKey: 'another-workspace' },
    ]);
    const before = new Date('2026-11-22T23:59:59.999Z');
    const after = new Date('2026-11-23T00:00:00.000Z');
    const debit = { ...base, type: 'consume', createdAt: after, providerMode: 'platform' };
    const rows = [
      { ...debit, grantId: paid, amount: -1.25, createdAt: before },
      { ...debit, grantId: welcome, amount: -0.5, createdAt: before },
      { ...debit, grantId: paid, amount: -0.1, providerMode: 'byok', builderRuntimeUsed: 1 },
      { ...debit, grantId: welcome, amount: -0.06667, providerMode: 'byok' },
      { ...debit, grantId: promo, amount: -0.76, metadata: { kind: 'image_generation' } },
      { ...debit, grantId: unrelated, amount: -0.00001 },
      { ...debit, grantId: paid, amount: -5, type: 'reserve' },
      { ...debit, grantId: paid, amount: 5, type: 'refund' },
      { ...debit, grantId: paid, amount: -50, createdAt: new Date('2026-11-16T23:59:59.999Z') },
      { ...debit, grantId: paid, amount: -50, projectId: id() },
      { ...debit, grantId: paid, amount: -50, workspaceId: id() },
    ];
    await Transaction.collection.insertMany(rows.map((row, index) => ({ ...row, idempotencyKey: String(index) })));
    const token = { workspaceId: base.workspaceId, projectId: project.aiProjectId, timestamp: after, providerMode: 'byok', totalTokens: 12_000 };
    await TokenUsage.collection.insertMany([token, { ...token, providerMode: 'platform' }, { ...token, workspaceId: id() }]);
    const usage = await getProjectUsage(project, 7, new Date('2026-11-23T13:00:00.000Z'));
    assert.equal(usage.days.length, 7);
    assert.equal(usage.days[0].date, '2026-11-17');
    assert.deepEqual(usage.days[5].credits.platform, { purchased: 1.25, free: 0.5, other: 0, unknown: 0 });
    assert.deepEqual(usage.days[6].credits, {
      platform: { purchased: 0, free: 0, other: 0, unknown: 0.00001 },
      byok: { purchased: 0.1, free: 0.06667, other: 0, unknown: 0 },
      images: { purchased: 0, free: 0, other: 0.76, unknown: 0 },
    });
    assert.deepEqual(usage.byok, { minutes: 1, textTokens: 12_000 });
  } finally {
    await mongoose.disconnect();
  }
});
