import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Stripe from 'stripe';
import { checkout, stripeWebhook } from '../billing/billingController.js';
import type { Request, Response } from 'express';
import { referralLink, referringMember, rewardPaidReferral } from '../billing/referrals.js';
import { Profile } from '../models/Profile.mongoose.js';
import Workspace from '../models/Workspace.mongoose.js';
import Member from '../models/WorkspaceMember.mongoose.js';
import Grant from '../models/CreditGrant.mongoose.js';
import Transaction from '../models/CreditTransaction.mongoose.js';
import ReferralRewardNotification from '../models/ReferralRewardNotification.mongoose.js';
import PreviewCommentNotification from '../models/PreviewCommentNotification.mongoose.js';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { listUserInbox, readUserInbox } from '../services/UserInbox.js';
import { syncProfile } from '../controllers/profile/profileSyncController.js';

const port = process.env.BILLING_TEST_MONGO_PORT;
test('referrals reward a paid subscriber once and each paid renewal once across webhook retries', { skip: !port }, async t => {
  assert.match(port!, /^\d{1,5}$/);
  await mongoose.connect('mongodb://127.0.0.1:' + port + '/bump_referral_test_' + randomUUID().replaceAll('-', '') + '?directConnection=true');
  try {
    await Promise.all([Profile.init(), Workspace.init(), Member.init(), Grant.init(), Transaction.init(), ReferralRewardNotification.init()]);
    const recipient = await Workspace.create({ name: 'Friends', handle: 'friends' });
    const member = await Member.create({ workspaceId: recipient._id, userId: 'inviter', role: 'editor' });
    const req = { body: { workspaceId: String(recipient._id) }, userId: 'inviter' } as Request;
    const res = { json: (value: unknown) => value } as Response;
    const [a, b] = await Promise.all([referralLink(req, res), referralLink(req, res)]) as unknown as { code: string }[];
    assert.equal(a.code, b.code);
    assert.equal(await referringMember(a.code, 'inviter'), undefined);
    assert.equal(await referringMember('invalid', 'new-user'), undefined);
    const referredByMember = await referringMember(a.code, 'new-user');
    assert.equal(String(referredByMember), String(member._id));
    await Profile.create({ auth0Id: 'new-user', name: 'New', email: 'new@fixture.test', referredByMember });
    const invoice = { subscriberId: 'new-user', subscriptionId: 'sub-1', invoiceId: 'invoice-1', workspaceId: String(new mongoose.Types.ObjectId()),
      reason: 'subscription_create', amountPaid: 500, periodStart: Date.UTC(2026, 0, 25) / 1000 };
    const inviterProfile = await Profile.create({ auth0Id: 'inviter', name: 'Inviter', email: 'inviter@fixture.test' });
    await syncProfile({ userId: 'inviter', userEmail: 'inviter@fixture.test', headers: {},
      body: { referralCode: a.code } }, {
      status(code: number) { assert.equal(code, 200); return this; },
      json(value: { success: boolean }) { assert.equal(value.success, true); },
    });
    assert.equal((await Profile.findById(inviterProfile._id).select('+referredByMember'))?.referredByMember, undefined);
    const selfInvoice = { ...invoice, subscriberId: 'inviter', subscriptionId: 'sub-self', invoiceId: 'invoice-self' };
    await rewardPaidReferral(selfInvoice);
    // Even a bad legacy attribution cannot pay the inviter for subscribing
    // from a different workspace under their own account.
    await Profile.collection.updateOne({ _id: inviterProfile._id }, { $set: { referredByMember: member._id } });
    try {
      await rewardPaidReferral(selfInvoice);
    } finally {
      await Profile.collection.updateOne({ _id: inviterProfile._id }, { $unset: { referredByMember: '' } });
    }
    await rewardPaidReferral({ ...invoice, amountPaid: 0 });
    await rewardPaidReferral({ ...invoice, workspaceId: String(recipient._id) });
    await rewardPaidReferral({ ...invoice, reason: 'subscription_update' });
    await Profile.create({ auth0Id: 'organic', name: 'Organic', email: 'organic@fixture.test' });
    await rewardPaidReferral({ ...invoice, subscriberId: 'organic' });
    assert.equal(await Grant.countDocuments(), 0);
    assert.equal(await ReferralRewardNotification.countDocuments(), 0);
    const failNotification = t.mock.method(ReferralRewardNotification, 'create', async () => {
      throw new Error('Fixture inbox write failed');
    });
    try {
      await assert.rejects(rewardPaidReferral(invoice), /Fixture inbox write failed/);
    } finally {
      failNotification.mock.restore();
    }
    assert.equal((await Workspace.findById(recipient._id))?.creditsBalance, 0);
    assert.equal(await Grant.countDocuments(), 0);
    await Promise.all(Array.from({ length: 4 }, () => rewardPaidReferral(invoice)));
    assert.equal((await Workspace.findById(recipient._id))?.creditsBalance, 50);
    const renewal = { ...invoice, invoiceId: 'invoice-2', reason: 'subscription_cycle', periodStart: Date.UTC(2026, 1, 25) / 1000 };
    await rewardPaidReferral({ ...renewal, reason: 'subscription_create', subscriptionId: 'another-subscription' });
    assert.equal(await Grant.countDocuments(), 1);
    await Promise.all(Array.from({ length: 4 }, () => rewardPaidReferral(renewal)));
    assert.equal((await Workspace.findById(recipient._id))?.creditsBalance, 60);
    assert.equal(await Grant.countDocuments(), 2);
    assert.equal(await Transaction.countDocuments({ type: 'grant' }), 2);
    const list = async (userId: string) => {
      let notifications: Array<{ id: string; credits: number; kind: string; workspaceName: string; readAt?: Date }> = [];
      await listUserInbox({ userId } as Request, {
        set() {},
        json(value: { notifications: typeof notifications }) { notifications = value.notifications; },
      } as unknown as Response);
      return notifications;
    };
    const notifications = await list('inviter');
    assert.equal(notifications.length, 2);
    assert.deepEqual(notifications.map(item => [item.credits, item.kind, item.workspaceName]).sort(), [
      [10, 'referral_renewed', 'Friends'], [50, 'referral_subscribed', 'Friends'],
    ]);
    assert.deepEqual(await list('new-user'), []);
    const markRead = (userId: string, id: string) => readUserInbox({ userId, params: { id } } as unknown as Request, res);
    await markRead('new-user', notifications[0].id);
    assert.equal((await list('inviter')).filter(item => item.readAt).length, 0);
    await markRead('inviter', notifications[0].id);
    assert.equal((await list('inviter')).filter(item => item.readAt).length, 1);
    const project = await ProjectMetadata.create({
      workspaceId: recipient._id, userId: 'inviter', creatorId: 'inviter', name: 'Preview notes',
      aiProjectId: new mongoose.Types.ObjectId(), projectPath: 'fixture/preview-notes',
    });
    const comment = await PreviewCommentNotification.create({
      recipientId: 'inviter', projectId: project._id, kind: 'comment', threadId: 'thread', messageId: 'message',
      createdAt: new Date(Date.now() + 1000),
    });
    const combined = await list('inviter');
    assert.equal(combined[0].id, String(comment._id));
    assert.equal(combined[0].kind, 'comment');
    await markRead('inviter', 'all');
    assert.equal((await list('inviter')).filter(item => item.readAt).length, 3);

    // Carry the metadata produced by Checkout through a locally signed webhook.
    const paid = await Workspace.create({ name: 'Subscriber', handle: 'subscriber' });
    await Member.create({ workspaceId: paid._id, userId: 'webhook-user', role: 'owner' });
    await Profile.create({ auth0Id: 'webhook-user', name: 'Paid', email: 'paid@fixture.test', referredByMember });
    const config = { BUMPAI_ENVIRONMENT: 'dev', STRIPE_SECRET_KEY: 'sk_test_fixture',
      STRIPE_WEBHOOK_SECRET: 'whsec_fixture', STRIPE_PRICE_SOLO_BLOCK: 'price_fixture' };
    const original = Object.fromEntries(Object.keys(config).map(key => [key, process.env[key]]));
    Object.assign(process.env, config);
    try {
      const sdk = new Stripe(config.STRIPE_SECRET_KEY);
      const createSession = t.mock.method(Object.getPrototypeOf(sdk.checkout.sessions), 'create',
        async (_params: Stripe.Checkout.SessionCreateParams) => ({ url: 'https://checkout.example.test/session' }));
      await checkout({ userId: 'webhook-user', body: { workspaceId: String(paid._id), planId: 'solo',
        platformCredits: 100, subscriberId: 'organic' } } as Request, res);
      assert.equal(createSession.mock.callCount(), 1);
      const params = createSession.mock.calls[0].arguments[0] as Stripe.Checkout.SessionCreateParams;
      const metadata = params.subscription_data?.metadata;
      assert.equal(metadata?.subscriberId, 'webhook-user');
      assert.equal(metadata?.workspaceId, String(paid._id));
      t.mock.method(Object.getPrototypeOf(sdk.subscriptions), 'retrieve', async () => ({
        id: 'sub_fixture', metadata, items: { data: [{ price: { id: 'price_fixture' }, quantity: 1,
          current_period_start: invoice.periodStart, current_period_end: renewal.periodStart }] },
      }));
      for (const period of [invoice, invoice, renewal]) {
        const body = JSON.stringify({ id: 'evt_' + period.invoiceId, type: 'invoice.paid', livemode: false, data: { object: {
          id: period.invoiceId, parent: { subscription_details: { subscription: 'sub_fixture', metadata } },
          billing_reason: period.reason, status: 'paid', amount_paid: 500, currency: 'usd',
          lines: { data: [{ amount: 500, pricing: { price_details: { price: 'price_fixture' } },
            quantity: 1, period: { start: period.periodStart } }] },
        } } });
        const signature = sdk.webhooks.generateTestHeaderString({ payload: body, secret: config.STRIPE_WEBHOOK_SECRET });
        let received = false;
        await stripeWebhook({ headers: { 'stripe-signature': signature }, body: Buffer.from(body) } as unknown as Request,
          { json: (result: { received: boolean }) => { received = result.received; } } as Response);
        assert.equal(received, true);
      }
      assert.equal((await Workspace.findById(recipient._id))?.creditsBalance, 120);
      assert.equal(await Grant.countDocuments({ workspaceId: recipient._id }), 4);
      assert.equal((await list('inviter')).filter(item => !item.readAt).length, 2);
    } finally {
      for (const [key, value] of Object.entries(original)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  } finally {
    await mongoose.disconnect();
  }
});
