import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isRolloverCreditSource,
  purchasedCreditExpiresAt,
  PURCHASED_CREDIT_ROLLOVER_MONTHS,
} from '../billing/creditPolicy.js';
import { alignRolloverCreditExpiries } from '../billing/creditService.js';
import { previewChange } from '../billing/billingController.js';
import CreditGrant from '../models/CreditGrant.mongoose.js';
import Workspace from '../models/Workspace.mongoose.js';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import WorkspaceSubscription from '../models/WorkspaceSubscription.mongoose.js';
import type { BillingChangePreview, BillingPlanId } from '../../src/types/settings.js';

test('paid monthly credits expire two calendar months after purchase', () => {
  const purchasedAt = new Date('2026-08-06T14:30:45.123Z');
  assert.equal(PURCHASED_CREDIT_ROLLOVER_MONTHS, 2);
  assert.equal(purchasedCreditExpiresAt(purchasedAt).toISOString(), '2026-10-06T14:30:45.123Z');
});

test('two-month expiry clamps month-end dates safely', () => {
  assert.equal(
    purchasedCreditExpiresAt(new Date('2026-12-31T10:00:00.000Z')).toISOString(),
    '2027-02-28T10:00:00.000Z',
  );
  assert.equal(
    purchasedCreditExpiresAt(new Date('2027-12-31T10:00:00.000Z')).toISOString(),
    '2028-02-29T10:00:00.000Z',
  );
});

test('rollover applies to subscription and paid upgrade credits only', () => {
  assert.equal(isRolloverCreditSource('monthly'), true);
  assert.equal(isRolloverCreditSource('upgrade_delta'), true);
  assert.equal(isRolloverCreditSource('daily'), false);
  assert.equal(isRolloverCreditSource('bonus'), false);
  assert.equal(isRolloverCreditSource('topup'), false);
});

test('invalid purchase dates are rejected', () => {
  assert.throws(() => purchasedCreditExpiresAt(new Date('invalid')), /valid purchase date/);
});

test('existing available monthly grants are aligned to the rollover policy', async (t) => {
  const originalFind = CreditGrant.find;
  const originalUpdateOne = CreditGrant.updateOne;
  const updates: Array<{ filter: unknown; update: unknown }> = [];
  let capturedQuery: any;

  (CreditGrant as any).find = (query: unknown) => {
    capturedQuery = query;
    return {
      select: async () => [{
        _id: 'grant-1',
        grantedAt: new Date('2026-08-06T12:00:00.000Z'),
        expiresAt: new Date('2026-09-06T12:00:00.000Z'),
      }],
    };
  };
  (CreditGrant as any).updateOne = async (filter: unknown, update: unknown) => {
    updates.push({ filter, update });
  };
  t.after(() => {
    (CreditGrant as any).find = originalFind;
    (CreditGrant as any).updateOne = originalUpdateOne;
  });

  await alignRolloverCreditExpiries('507f1f77bcf86cd799439011');

  assert.deepEqual(capturedQuery.source.$in, ['monthly', 'upgrade_delta']);
  assert.equal(capturedQuery.remaining.$gt, 0);
  assert.equal(updates.length, 1);
  assert.equal((updates[0].update as any).$set.expiresAt.toISOString(), '2026-10-06T12:00:00.000Z');
});

test('scheduled plan changes show zero due today and immediate changes show their estimated charge', async (t) => {
  const workspaceId = '0123456789abcdef01234567';
  const now = Date.now();
  const billingPeriod = { periodStart: new Date(now - 86_400_000), periodEnd: new Date(now + 86_400_000) };
  let current: { planId: BillingPlanId; creditAllowance: number; periodStart?: Date; periodEnd?: Date } =
    { planId: 'team', creditAllowance: 100, ...billingPeriod };
  t.mock.method(WorkspaceMember, 'findOne', async () => ({ role: 'owner' }));
  t.mock.method(Workspace, 'findById', async () => ({ _id: workspaceId, creditsBalance: 175.04914 }));
  t.mock.method(WorkspaceSubscription, 'findOneAndUpdate', async () => current);

  async function preview(planId: BillingPlanId, platformCredits: number) {
    let result: BillingChangePreview | undefined;
    await previewChange({ body: { workspaceId, planId, platformCredits } } as never, {
      status: (code: number) => assert.fail(`Unexpected status ${code}`),
      json: (data: BillingChangePreview) => { result = data; },
    } as never);
    assert.ok(result);
    return result;
  }

  const downgrade = await preview('solo', 100);
  assert.equal(downgrade.effective, 'period_end');
  assert.equal(downgrade.chargeTodayEstimateUsd, 0);
  assert.equal(downgrade.newBalance, 175.04914);

  current = { planId: 'solo', creditAllowance: 100, ...billingPeriod };
  assert.equal((await preview('team', 100)).chargeTodayEstimateUsd, 2.50);
  current = { planId: 'free', creditAllowance: 20 };
  assert.equal((await preview('solo', 100)).chargeTodayEstimateUsd, 5);
});
