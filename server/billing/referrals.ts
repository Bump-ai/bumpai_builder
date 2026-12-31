import { randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import Workspace from '../models/Workspace.mongoose.js';
import { Profile } from '../models/Profile.mongoose.js';
import CreditGrant from '../models/CreditGrant.mongoose.js';
import ReferralRewardNotification from '../models/ReferralRewardNotification.mongoose.js';
import { grantCredits } from './creditService.js';

export async function referralLink(req: Request, res: Response) {
  const workspaceId = req.body?.workspaceId;
  if (typeof workspaceId !== 'string' || !mongoose.isObjectIdOrHexString(workspaceId)) {
    return res.status(400).json({ error: 'Choose a workspace first.' });
  }
  const member = { workspaceId, userId: req.userId };
  await WorkspaceMember.updateOne({ ...member, referralCode: { $exists: false } },
    { $set: { referralCode: randomBytes(16).toString('hex') } });
  const result = await WorkspaceMember.findOne(member).select('+referralCode');
  if (!result) return res.status(403).json({ error: 'Workspace membership required.' });
  return res.json({ code: result.referralCode });
}

export async function referringMember(code: unknown, userId: string) {
  if (typeof code !== 'string' || !/^[a-f0-9]{32}$/.test(code)) return undefined;
  const member = await WorkspaceMember.findOne({ referralCode: code, userId: { $ne: userId } }).select('_id');
  return member?._id;
}

interface PaidReferral {
  subscriberId?: string;
  workspaceId: string;
  subscriptionId: string;
  invoiceId: string;
  reason?: string | null;
  amountPaid: number;
  periodStart?: number;
}

export async function rewardPaidReferral(invoice: PaidReferral) {
  if (!invoice.subscriberId || !(invoice.amountPaid > 0) || !invoice.periodStart ||
      !['subscription_create', 'subscription_cycle'].includes(invoice.reason ?? '')) return;
  const profile = await Profile.findOne({ auth0Id: invoice.subscriberId, deletedAt: null,
    referredByMember: { $exists: true, $ne: null } }).select('+referredByMember');
  if (!profile) return;
  const member = await WorkspaceMember.findById(profile.referredByMember);
  if (!member || member.userId === invoice.subscriberId || String(member.workspaceId) === invoice.workspaceId) return;
  const month = new Date(invoice.periodStart * 1000).toISOString().slice(0, 7);
  const grantKey = `referral:${profile._id}:${month}`;
  await mongoose.connection.transaction(async session => {
    // Serialize payments from all workspaces belonging to this subscriber.
    const prior = await Profile.findOneAndUpdate({ _id: profile._id }, [
      { $set: { referralFirstSubscription: { $ifNull: ['$referralFirstSubscription', { $literal: invoice.subscriptionId }] } } },
    ], { session, returnDocument: 'before', updatePipeline: true }).select('+referralFirstSubscription');
    if (!prior || (invoice.reason === 'subscription_create' && prior.referralFirstSubscription &&
        prior.referralFirstSubscription !== invoice.subscriptionId)) return;
    if (await CreditGrant.exists({ grantKey }).session(session)) return;
    const recipient = await Workspace.findById(member.workspaceId).select('name').session(session).lean();
    if (!recipient) return;
    const grant = await grantCredits({ workspaceId: member.workspaceId, source: 'bonus',
      amount: prior.referralFirstSubscription ? 10 : 50, grantKey, session,
      metadata: { reason: 'Subscription referral', invoiceId: invoice.invoiceId, periodMonth: month } });
    if (!grant) return;
    // Commit the reward and its receipt together. Reuse the grant ID so one
    // payment can never create two receipts.
    await ReferralRewardNotification.create([{
      _id: grant._id,
      recipientId: member.userId,
      workspaceName: recipient.name,
      kind: prior.referralFirstSubscription ? 'referral_renewed' : 'referral_subscribed',
      credits: grant.amount,
      createdAt: grant.grantedAt,
    }], { session });
  });
}
