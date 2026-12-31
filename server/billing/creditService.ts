import { FREE_DAILY_CREDITS, tierForBlockPrice } from './catalog.js';
import { BUILD_REVENUE_USD_PER_CREDIT, LEGACY_REVENUE_USD_PER_CREDIT } from './buildPricing.js';
import mongoose from 'mongoose';
import CreditGrant, { type CreditSource } from '../models/CreditGrant.mongoose.js';
import CreditReservation from '../models/CreditReservation.mongoose.js';
import CreditTransaction from '../models/CreditTransaction.mongoose.js';
import GeneratedAsset from '../models/GeneratedAsset.mongoose.js';
import Workspace from '../models/Workspace.mongoose.js';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import WorkspaceSubscription from '../models/WorkspaceSubscription.mongoose.js';
import { calculateByokRuntimeCredits, roundCredits } from './runtimePricing.js';
import { purchasedCreditExpiresAt, ROLLOVER_CREDIT_SOURCES } from './creditPolicy.js';
import { imageCreditsForProviderCost } from './imagePricing.js';

const SOURCE_PRIORITY: Record<CreditSource, number> = {
  daily: 10,
  monthly: 20,
  upgrade_delta: 20,
  addon: 25,
  bonus: 30,
  promotion: 30,
  refund: 30,
  topup: 40,
};

export interface GrantCreditsInput {
  workspaceId: string | mongoose.Types.ObjectId;
  source: CreditSource;
  amount: number;
  grantKey: string;
  grantedAt?: Date;
  expiresAt?: Date;
  stripeEventId?: string;
  metadata?: Record<string, unknown>;
  syncWorkspaceBalance?: boolean;
  session?: mongoose.ClientSession;
}

export interface ReserveCreditsInput {
  workspaceId: string | mongoose.Types.ObjectId;
  memberId: string;
  projectId: string | mongoose.Types.ObjectId;
  requestId: string;
  amount?: number;
}

export interface SettleCreditsInput {
  requestId: string;
  actualCredits: number;
  estimatedCostUsd: number;
  estimatedComputeUsd?: number;
  model: string;
  sessionId?: string;
}

export interface ChargeByokRuntimeInput {
  workspaceId: string | mongoose.Types.ObjectId;
  memberId: string;
  projectId: string | mongoose.Types.ObjectId;
  requestId: string;
  runtimeMs: number;
  model: string;
}

export interface ByokRuntimeCharge {
  requestedCredits: number;
  chargedCredits: number;
  runtimeMinutes: number;
  exhausted: boolean;
}

function utcDayWindow(now = new Date()): { start: Date; end: Date; key: string } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start, end, key: start.toISOString().slice(0, 10) };
}

export async function grantCredits(input: GrantCreditsInput) {
  const amount = Math.max(0, Math.floor(input.amount));
  if (amount === 0) return null;
  try {
    const grantData = {
      workspaceId: input.workspaceId,
      source: input.source,
      amount,
      remaining: amount,
      priority: SOURCE_PRIORITY[input.source],
      grantedAt: input.grantedAt,
      expiresAt: input.expiresAt,
      grantKey: input.grantKey,
      metadata: input.metadata,
    };
    const grant = input.session
      ? (await CreditGrant.create([grantData], { session: input.session }))[0]
      : await CreditGrant.create(grantData);
    const transaction = {
      workspaceId: input.workspaceId,
      grantId: grant._id,
      type: 'grant' as const,
      amount,
      idempotencyKey: `grant:${input.grantKey}`,
      stripeEventId: input.stripeEventId,
      metadata: input.metadata,
    };
    if (input.session) await CreditTransaction.create([transaction], { session: input.session });
    else await CreditTransaction.create(transaction);
    if (input.syncWorkspaceBalance !== false) {
      await Workspace.findByIdAndUpdate(input.workspaceId, { $inc: { creditsBalance: amount } }, { session: input.session });
    }
    return grant;
  } catch (error: any) {
    if (!input.session && error?.code === 11000) return CreditGrant.findOne({ grantKey: input.grantKey });
    throw error;
  }
}

export async function ensureCreditLedger(workspaceId: string | mongoose.Types.ObjectId) {
  const hasGrant = await CreditGrant.exists({ workspaceId });
  if (hasGrant) return;
  const workspace = await Workspace.findById(workspaceId).select('creditsBalance');
  const legacyBalance = Math.max(0, Math.floor(workspace?.creditsBalance ?? 0));
  if (legacyBalance > 0) {
    await grantCredits({
      workspaceId,
      source: 'bonus',
      amount: legacyBalance,
      grantKey: `legacy:${workspaceId}`,
      metadata: { reason: 'Pre-ledger balance migration' },
      syncWorkspaceBalance: false,
    });
  }
}

export async function ensureDailyCredits(workspaceId: string | mongoose.Types.ObjectId) {
  await ensureCreditLedger(workspaceId);
  const { start, end, key } = utcDayWindow();
  const welcomeGrant = await CreditGrant.findOne({
    workspaceId,
    grantKey: `welcome:${workspaceId}`,
    grantedAt: { $gte: start, $lt: end },
  });
  // The welcome grant supplies the Free allowance on signup day.
  if (welcomeGrant) return welcomeGrant;
  return grantCredits({
    workspaceId,
    source: 'daily',
    amount: FREE_DAILY_CREDITS,
    expiresAt: end,
    grantKey: `daily:${workspaceId}:${key}`,
  });
}

/**
 * Safely upgrades still-available grants created under the old one-period
 * policy. This is idempotent and leaves free, welcome, admin, and top-up
 * credits unchanged.
 */
export async function alignRolloverCreditExpiries(workspaceId: string | mongoose.Types.ObjectId) {
  const grants = await CreditGrant.find({
    workspaceId,
    source: { $in: [...ROLLOVER_CREDIT_SOURCES] },
    remaining: { $gt: 0 },
  }).select('_id grantedAt expiresAt');

  await Promise.all(grants.map(async (grant) => {
    const expiresAt = purchasedCreditExpiresAt(grant.grantedAt);
    if (grant.expiresAt?.getTime() === expiresAt.getTime()) return;
    await CreditGrant.updateOne({ _id: grant._id, remaining: { $gt: 0 } }, { $set: { expiresAt } });
  }));
}

export async function expireCredits(workspaceId: string | mongoose.Types.ObjectId) {
  await alignRolloverCreditExpiries(workspaceId);
  const workspace = await Workspace.findById(workspaceId).select('reservedCredits');
  if ((workspace?.reservedCredits ?? 0) > 0) return;
  const expired = await CreditGrant.find({ workspaceId, remaining: { $gt: 0 }, expiresAt: { $lte: new Date() } });
  for (const grant of expired) {
    const remaining = grant.remaining;
    const updated = await CreditGrant.findOneAndUpdate(
      { _id: grant._id, remaining },
      { $set: { remaining: 0 } },
      { new: true },
    );
    if (!updated) continue;
    await Workspace.findByIdAndUpdate(workspaceId, { $inc: { creditsBalance: -remaining } });
    await CreditTransaction.create({
      workspaceId,
      grantId: grant._id,
      type: 'expire',
      amount: -remaining,
      idempotencyKey: `expire:${grant.grantKey}`,
    }).catch((error: any) => {
      if (error?.code !== 11000) throw error;
    });
  }
}

async function workspaceRevenuePerCredit(workspaceId: string | mongoose.Types.ObjectId) {
  const [subscription, oldGrant] = await Promise.all([
    WorkspaceSubscription.findOne({ workspaceId, status: { $in: ['active', 'trialing', 'past_due'] } })
      .select('stripePriceId').lean(),
    CreditGrant.exists({ workspaceId, remaining: { $gt: 0 }, source: { $in: ['monthly', 'upgrade_delta', 'promotion'] },
      'metadata.catalogVersion': { $ne: 'blocks-v4' }, $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] }),
  ]);
  const oldPrice = subscription?.stripePriceId && !tierForBlockPrice(subscription.stripePriceId, 1);
  return oldPrice || oldGrant ? LEGACY_REVENUE_USD_PER_CREDIT : BUILD_REVENUE_USD_PER_CREDIT;
}

export async function reserveCredits(input: ReserveCreditsInput) {
  const amount = Math.max(1, Math.floor(input.amount ?? Number(process.env.CREDIT_RESERVATION_AMOUNT || 5)));
  const existing = await CreditReservation.findOne({ requestId: input.requestId });
  if (existing) return existing;

  const staleReservations = await CreditReservation.find({
    workspaceId: input.workspaceId,
    status: { $in: ['active', 'settling'] },
    expiresAt: { $lte: new Date() },
  }).select('requestId');
  for (const stale of staleReservations) await releaseCreditReservation(stale.requestId);

  const subscription = await WorkspaceSubscription.findOne({ workspaceId: input.workspaceId }).select('planId');
  if (!subscription || subscription.planId === 'free') await ensureDailyCredits(input.workspaceId);
  else await ensureCreditLedger(input.workspaceId);
  await expireCredits(input.workspaceId);

  const revenueUsdPerCredit = await workspaceRevenuePerCredit(input.workspaceId);
  const member = await WorkspaceMember.findOne({ workspaceId: input.workspaceId, userId: input.memberId });
  if (!member) throw Object.assign(new Error('Workspace membership was not found.'), { code: 'MEMBERSHIP_REQUIRED' });
  const memberFilter: Record<string, unknown> = { _id: member._id };
  if (member.creditLimit != null) {
    memberFilter.$expr = {
      $lte: [
        { $add: ['$creditsConsumed', { $ifNull: ['$reservedCredits', 0] }, amount] },
        '$creditLimit',
      ],
    };
  }
  const memberReserved = await WorkspaceMember.findOneAndUpdate(memberFilter, { $inc: { reservedCredits: amount } }, { new: true });
  if (!memberReserved) {
    throw Object.assign(new Error(`You've reached your monthly member limit of ${member.creditLimit} credits.`), { code: 'MEMBER_CREDIT_LIMIT' });
  }

  const workspace = await Workspace.findOneAndUpdate(
    { _id: input.workspaceId, creditsBalance: { $gte: amount }, $or: [
      { creditLimit: null },
      { $expr: { $lte: [{ $add: ['$creditsConsumed', { $ifNull: ['$reservedCredits', 0] }, amount] }, '$creditLimit'] } },
    ] },
    { $inc: { creditsBalance: -amount, reservedCredits: amount } },
    { new: true },
  );
  if (!workspace) {
    await WorkspaceMember.findByIdAndUpdate(member._id, { $inc: { reservedCredits: -amount } });
    throw Object.assign(new Error('Workspace credits exhausted. Please add credits or switch to BYOK.'), { code: 'CREDITS_EXHAUSTED' });
  }

  try {
    const reservation = await CreditReservation.create({
      ...input,
      amount, revenueUsdPerCredit,
      status: 'active',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    await CreditTransaction.create({
      workspaceId: input.workspaceId,
      memberId: input.memberId,
      projectId: input.projectId,
      type: 'reserve',
      amount: -amount,
      idempotencyKey: `reserve:${input.requestId}`,
      providerMode: 'platform',
      requestId: input.requestId,
    });
    return reservation;
  } catch (error) {
    await Workspace.findByIdAndUpdate(input.workspaceId, { $inc: { creditsBalance: amount, reservedCredits: -amount } });
    await WorkspaceMember.findByIdAndUpdate(member._id, { $inc: { reservedCredits: -amount } });
    throw error;
  }
}

async function consumeGrants(
  workspaceId: mongoose.Types.ObjectId,
  credits: number,
  requestId: string,
  details: {
    providerMode?: 'platform' | 'byok';
    memberId?: string;
    projectId?: string | mongoose.Types.ObjectId;
    modelName?: string;
    builderRuntimeUsed?: number;
    validAt?: Date;
    session?: mongoose.ClientSession;
    imageCostUsd?: number;
    modelCostUsd?: number;
  } = {},
) {
  let outstanding = credits;
  let sequence = 0;
  while (outstanding > 0.0000001) {
    const validAt = details.validAt ?? new Date();
    // Query dated grants first. MongoDB sorts missing dates before real dates,
    // which previously consumed non-expiring bonuses before paid credits.
    const expiringGrant = await CreditGrant.findOne({
      workspaceId,
      remaining: { $gt: 0 },
      expiresAt: { $gt: validAt },
    }).sort({ expiresAt: 1, priority: 1, grantedAt: 1 }).session(details.session ?? null);
    const grant = expiringGrant ?? await CreditGrant.findOne({
      workspaceId,
      remaining: { $gt: 0 },
      expiresAt: null,
    }).sort({ priority: 1, grantedAt: 1 }).session(details.session ?? null);
    if (!grant) throw new Error('Credit ledger is out of sync with the workspace balance.');
    const take = Math.min(outstanding, grant.remaining);
    const updated = await CreditGrant.findOneAndUpdate(
      { _id: grant._id, remaining: { $gte: take } },
      { $inc: { remaining: -take } },
      { session: details.session },
    );
    if (!updated) continue;
    const debit = {
      workspaceId,
      grantId: grant._id,
      memberId: details.memberId,
      projectId: details.projectId,
      type: 'consume' as const,
      amount: -take,
      idempotencyKey: details.imageCostUsd === undefined
        ? `consume:${requestId}:${sequence}`
        : `consume:image:${details.projectId}:${requestId}:${sequence}`,
      providerMode: details.providerMode ?? 'platform',
      modelName: details.modelName,
      builderRuntimeUsed: sequence === 0 ? details.builderRuntimeUsed : undefined,
      requestId,
      ...(details.modelCostUsd !== undefined && sequence === 0 && { estimatedCostUsd: details.modelCostUsd }),
      ...(details.imageCostUsd !== undefined && {
        estimatedCostUsd: sequence === 0 ? details.imageCostUsd : undefined,
        metadata: { kind: 'image_generation' },
      }),
    };
    if (details.session) await CreditTransaction.create([debit], { session: details.session });
    else await CreditTransaction.create(debit);
    outstanding = roundCredits(outstanding - take);
    sequence += 1;
  }
}

export async function chargeBuildImageUsage(input: Omit<ReserveCreditsInput, 'amount'> & { revenueUsdPerCredit?: number }) {
  const projectId = new mongoose.Types.ObjectId(String(input.projectId));
  const workspaceId = new mongoose.Types.ObjectId(String(input.workspaceId));
  const [usage] = await GeneratedAsset.aggregate<{ costUsd: number; modelName: string }>([
    { $match: {
      projectId,
      requestId: input.requestId,
      origin: 'build',
      storagePath: { $type: 'string' },
      'providerUsage.imageReturned': true,
      'providerUsage.estimatedUsd': { $gt: 0 },
    } },
    { $group: { _id: null, costUsd: { $sum: '$providerUsage.estimatedUsd' }, modelName: { $first: '$generationModel' } } },
  ]);
  const costUsd = usage?.costUsd ?? 0;
  if (!costUsd) return { requestedCredits: 0, chargedCredits: 0 };
  const rate = input.revenueUsdPerCredit ?? await workspaceRevenuePerCredit(workspaceId);
  const requestedCredits = imageCreditsForProviderCost(costUsd, rate);
  if (!requestedCredits) return { requestedCredits, chargedCredits: 0 };

  await ensureCreditLedger(workspaceId);
  await expireCredits(workspaceId);
  return mongoose.connection.transaction(async (session) => {
    const [existing] = await CreditTransaction.aggregate<{ chargedCredits: number }>([
      { $match: {
        workspaceId, projectId, requestId: input.requestId, type: 'consume',
        'metadata.kind': 'image_generation',
      } },
      { $group: { _id: null, chargedCredits: { $sum: { $abs: '$amount' } } } },
    ]).session(session);
    if (existing) return { requestedCredits, chargedCredits: roundCredits(existing.chargedCredits) };

    const workspace = await Workspace.findById(workspaceId).session(session);
    const member = await WorkspaceMember.findOne({ workspaceId, userId: input.memberId }).session(session);
    if (!workspace || !member) throw new Error('The build workspace or member is no longer available.');
    const workspaceAllowance = workspace.creditLimit == null ? Infinity :
      workspace.creditLimit - workspace.creditsConsumed - (workspace.reservedCredits ?? 0);
    const memberAllowance = member.creditLimit == null ? Infinity :
      member.creditLimit - member.creditsConsumed - (member.reservedCredits ?? 0);
    const chargedCredits = roundCredits(Math.min(requestedCredits, workspace.creditsBalance, workspaceAllowance, memberAllowance));
    if (!chargedCredits) return { requestedCredits, chargedCredits };

    // Workspace writes serialize concurrent charges. The transaction retries
    // against a fresh snapshot and commits the grants and ledger together.
    await Workspace.updateOne({ _id: workspaceId }, {
      $set: {
        creditsBalance: roundCredits(workspace.creditsBalance - chargedCredits),
        creditsConsumed: roundCredits(workspace.creditsConsumed + chargedCredits),
      },
    }, { session });
    await WorkspaceMember.updateOne({ _id: member._id }, {
      $set: { creditsConsumed: roundCredits(member.creditsConsumed + chargedCredits) },
    }, { session });
    await consumeGrants(workspaceId, chargedCredits, input.requestId, {
      memberId: input.memberId, projectId, imageCostUsd: costUsd, session, modelName: usage?.modelName,
    });
    return { requestedCredits, chargedCredits };
  });
}

/** Increase the hold for one active request before it makes another paid call. */
export async function extendBuildReservation(requestId: string, targetCredits: number): Promise<number> {
  return mongoose.connection.transaction(async session => {
    const reservation = await CreditReservation.findOne({ requestId, status: 'active' }).session(session);
    if (!reservation) throw new Error('This build no longer has an active credit reservation.');
    const extra = roundCredits(targetCredits - reservation.amount);
    if (!extra) return reservation.amount;
    const limitAllowsHold = { $or: [
      { creditLimit: null },
      { $expr: { $lte: [{ $add: ['$creditsConsumed', { $ifNull: ['$reservedCredits', 0] }, extra] }, '$creditLimit'] } },
    ] };
    const workspace = await Workspace.updateOne({
      _id: reservation.workspaceId, creditsBalance: { $gte: extra }, ...limitAllowsHold,
    }, { $inc: { reservedCredits: extra, creditsBalance: -extra } }, { session });
    const member = await WorkspaceMember.updateOne({
      workspaceId: reservation.workspaceId, userId: reservation.memberId, ...limitAllowsHold,
    }, { $inc: { reservedCredits: extra } }, { session });
    if (!workspace.modifiedCount || !member.modifiedCount) {
      throw new Error('Build stopped at the workspace balance or credit limit. Add credits or adjust the limit to continue.');
    }
    reservation.amount = roundCredits(reservation.amount + extra);
    await reservation.save({ session });
    await CreditTransaction.create([{
      workspaceId: reservation.workspaceId, memberId: reservation.memberId, projectId: reservation.projectId,
      type: 'reserve', amount: -extra, idempotencyKey: `reserve:${requestId}:${reservation.amount}`,
      providerMode: 'platform', requestId,
    }], { session });
    return reservation.amount;
  });
}

export async function settleCreditReservation(input: SettleCreditsInput) {
  const requested = roundCredits(input.actualCredits);
  return mongoose.connection.transaction(async session => {
    const reservation = await CreditReservation.findOne({ requestId: input.requestId }).session(session);
    if (!reservation || reservation.status !== 'active') return reservation;
    const workspace = await Workspace.findById(reservation.workspaceId).session(session);
    const member = await WorkspaceMember.findOne({
      workspaceId: reservation.workspaceId, userId: reservation.memberId,
    }).session(session);
    if (!workspace || !member) throw new Error('The build workspace or member is no longer available.');

    const workspaceHeadroom = workspace.creditLimit == null ? Infinity :
      workspace.creditLimit - workspace.creditsConsumed - (workspace.reservedCredits ?? 0);
    const memberHeadroom = member.creditLimit == null ? Infinity :
      member.creditLimit - member.creditsConsumed - (member.reservedCredits ?? 0);
    const extraAvailable = Math.max(0, Math.min(workspace.creditsBalance, workspaceHeadroom, memberHeadroom));
    const charged = roundCredits(Math.min(requested, reservation.amount + extraAvailable));
    const balanceAdjustment = Number((reservation.amount - charged).toFixed(5));

    await consumeGrants(reservation.workspaceId, charged, input.requestId, {
      memberId: reservation.memberId, projectId: reservation.projectId,
      modelName: input.model, modelCostUsd: input.estimatedCostUsd,
      validAt: reservation.createdAt, session,
    });
    await Workspace.updateOne({ _id: workspace._id }, {
      $inc: { reservedCredits: -reservation.amount },
      $set: {
        creditsBalance: roundCredits(workspace.creditsBalance + balanceAdjustment),
        creditsConsumed: roundCredits(workspace.creditsConsumed + charged),
      },
    }, { session });
    await WorkspaceMember.updateOne({ _id: member._id }, {
      $inc: { reservedCredits: -reservation.amount },
      $set: { creditsConsumed: roundCredits(member.creditsConsumed + charged) },
    }, { session });
    if (balanceAdjustment > 0) {
      await CreditTransaction.create([{
        workspaceId: reservation.workspaceId, memberId: reservation.memberId, projectId: reservation.projectId,
        type: 'release', amount: balanceAdjustment, idempotencyKey: `release:${input.requestId}`,
        providerMode: 'platform', requestId: input.requestId,
      }], { session });
    }
    reservation.status = 'settled';
    reservation.estimatedModelUsd = input.estimatedCostUsd;
    reservation.estimatedComputeUsd = input.estimatedComputeUsd;
    reservation.requestedCredits = requested;
    reservation.actualCredits = charged;
    await reservation.save({ session });
    return reservation;
  });
}

export async function releaseCreditReservation(requestId: string) {
  const reservation = await CreditReservation.findOneAndUpdate(
    { requestId, status: { $in: ['active', 'settling'] } },
    { $set: { status: 'released', actualCredits: 0 } },
    { new: true },
  );
  if (!reservation) return null;
  await Workspace.findByIdAndUpdate(reservation.workspaceId, {
    $inc: { reservedCredits: -reservation.amount, creditsBalance: reservation.amount },
  });
  await WorkspaceMember.findOneAndUpdate(
    { workspaceId: reservation.workspaceId, userId: reservation.memberId },
    { $inc: { reservedCredits: -reservation.amount } },
  );
  await CreditTransaction.create({
    workspaceId: reservation.workspaceId,
    memberId: reservation.memberId,
    projectId: reservation.projectId,
    type: 'release',
    amount: reservation.amount,
    idempotencyKey: `release:${requestId}`,
    providerMode: 'platform',
    requestId,
  }).catch((error: any) => {
    if (error?.code !== 11000) throw error;
  });
  return reservation;
}

export async function chargeByokRuntime(input: ChargeByokRuntimeInput): Promise<ByokRuntimeCharge> {
  const runtimeMinutes = input.runtimeMs > 0 ? input.runtimeMs / 60_000 : 0;
  const requestedCredits = calculateByokRuntimeCredits(input.runtimeMs);
  if (requestedCredits === 0) {
    return { requestedCredits: 0, chargedCredits: 0, runtimeMinutes, exhausted: false };
  }

  const existing = await CreditTransaction.aggregate<{ chargedCredits: number }>([
    { $match: { requestId: input.requestId, providerMode: 'byok', type: 'consume' } },
    { $group: { _id: null, chargedCredits: { $sum: { $abs: '$amount' } } } },
  ]);
  if (existing.length > 0) {
    const chargedCredits = roundCredits(existing[0].chargedCredits);
    return { requestedCredits, chargedCredits, runtimeMinutes, exhausted: chargedCredits < requestedCredits };
  }

  await ensureCreditLedger(input.workspaceId);
  await expireCredits(input.workspaceId);

  const [workspace, member] = await Promise.all([
    Workspace.findById(input.workspaceId).select('creditsBalance creditsConsumed creditLimit'),
    WorkspaceMember.findOne({ workspaceId: input.workspaceId, userId: input.memberId })
      .select('creditsConsumed reservedCredits creditLimit'),
  ]);
  if (!workspace) throw Object.assign(new Error('Workspace was not found.'), { code: 'WORKSPACE_NOT_FOUND' });
  if (!member) throw Object.assign(new Error('Workspace membership was not found.'), { code: 'MEMBERSHIP_REQUIRED' });

  const workspaceLimitRemaining = workspace.creditLimit == null
    ? Number.POSITIVE_INFINITY
    : Math.max(0, workspace.creditLimit - workspace.creditsConsumed);
  const memberLimitRemaining = member.creditLimit == null
    ? Number.POSITIVE_INFINITY
    : Math.max(0, member.creditLimit - member.creditsConsumed - (member.reservedCredits ?? 0));
  const chargedCredits = roundCredits(Math.min(
    requestedCredits,
    Math.max(0, workspace.creditsBalance),
    workspaceLimitRemaining,
    memberLimitRemaining,
  ));

  if (chargedCredits === 0) {
    return { requestedCredits, chargedCredits: 0, runtimeMinutes, exhausted: true };
  }

  const workspaceFilter: Record<string, unknown> = {
    _id: workspace._id,
    creditsBalance: { $gte: chargedCredits },
  };
  if (workspace.creditLimit != null) {
    workspaceFilter.$expr = { $lte: [{ $add: ['$creditsConsumed', chargedCredits] }, '$creditLimit'] };
  }
  const chargedWorkspace = await Workspace.findOneAndUpdate(
    workspaceFilter,
    { $inc: { creditsBalance: -chargedCredits, creditsConsumed: chargedCredits } },
    { new: true },
  );
  if (!chargedWorkspace) {
    return { requestedCredits, chargedCredits: 0, runtimeMinutes, exhausted: true };
  }

  const memberFilter: Record<string, unknown> = { _id: member._id };
  if (member.creditLimit != null) {
    memberFilter.$expr = {
      $lte: [
        { $add: ['$creditsConsumed', { $ifNull: ['$reservedCredits', 0] }, chargedCredits] },
        '$creditLimit',
      ],
    };
  }
  const chargedMember = await WorkspaceMember.findOneAndUpdate(
    memberFilter,
    { $inc: { creditsConsumed: chargedCredits } },
    { new: true },
  );
  if (!chargedMember) {
    await Workspace.findByIdAndUpdate(workspace._id, {
      $inc: { creditsBalance: chargedCredits, creditsConsumed: -chargedCredits },
    });
    return { requestedCredits, chargedCredits: 0, runtimeMinutes, exhausted: true };
  }

  try {
    await consumeGrants(workspace._id, chargedCredits, input.requestId, {
      providerMode: 'byok',
      memberId: input.memberId,
      projectId: input.projectId,
      modelName: input.model,
      builderRuntimeUsed: runtimeMinutes,
    });
  } catch (error) {
    await Promise.all([
      Workspace.findByIdAndUpdate(workspace._id, {
        $inc: { creditsBalance: chargedCredits, creditsConsumed: -chargedCredits },
      }),
      WorkspaceMember.findByIdAndUpdate(member._id, { $inc: { creditsConsumed: -chargedCredits } }),
    ]);
    throw error;
  }

  return {
    requestedCredits,
    chargedCredits,
    runtimeMinutes,
    exhausted: chargedCredits < requestedCredits,
  };
}

export async function getCreditBuckets(
  workspaceId: string | mongoose.Types.ObjectId,
  options: { skipExpiry?: boolean } = {},
) {
  if (!options.skipExpiry) await expireCredits(workspaceId);
  return CreditGrant.aggregate<{ source: CreditSource; remaining: number; expiresAt: Date | null }>([
    { $match: { workspaceId: new mongoose.Types.ObjectId(workspaceId.toString()), remaining: { $gt: 0 } } },
    { $group: {
      _id: { source: '$source', expiresAt: { $ifNull: ['$expiresAt', null] } },
      remaining: { $sum: '$remaining' },
    } },
    { $project: {
      _id: 0,
      source: '$_id.source',
      remaining: 1,
      expiresAt: '$_id.expiresAt',
      expirySort: { $ifNull: ['$_id.expiresAt', new Date('9999-12-31T23:59:59.999Z')] },
    } },
    { $sort: { expirySort: 1, source: 1 } },
    { $project: { source: 1, remaining: 1, expiresAt: 1 } },
  ]);
}
