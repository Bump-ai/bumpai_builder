import type { Request, Response } from 'express';
import Stripe from 'stripe';
import mongoose from 'mongoose';
import { getAppOrigin } from '../utils/appOrigin.js';
import Workspace from '../models/Workspace.mongoose.js';
import WorkspaceMember from '../models/WorkspaceMember.mongoose.js';
import WorkspaceSubscription from '../models/WorkspaceSubscription.mongoose.js';
import WorkspaceBillingHistory from '../models/WorkspaceBillingHistory.mongoose.js';
import CreditGrant from '../models/CreditGrant.mongoose.js';
import CreditTransaction from '../models/CreditTransaction.mongoose.js';
import { ensureCreditLedger, ensureDailyCredits, expireCredits, getCreditBuckets, grantCredits } from './creditService.js';
import { BILLING_TIERS, FREE_DAILY_CREDITS, MONTHLY_PROMOTIONAL_CREDITS, findBillingTier, BLOCK_SIZE, legacyBillingTier, tierForBlockPrice, invoiceCreditAmounts, isImmediateUpgrade, monthlyPromotionGrantKey,  upgradeCreditDelta, type BillingPlanId } from './catalog.js';
import { purchasedCreditExpiresAt } from './creditPolicy.js';
import { assertStripeObjectMode, expectedStripeLivemode, validatedStripeKey } from './stripeEnvironment.js';

import { rewardPaidReferral } from './referrals.js';
import { queueAdsPurchase, saveAdsCheckout } from '../services/platformAdConversions.js';

function stripeClient(): Stripe {
  return new Stripe(validatedStripeKey(), { apiVersion: '2026-10-28.endive' });
}

function toDate(seconds: number | null | undefined): Date | undefined {
  return typeof seconds === 'number' ? new Date(seconds * 1000) : undefined;
}

function stripeId(value: string | { id: string } | null | undefined): string | undefined {
  return typeof value === 'string' ? value : value?.id;
}

async function ownerWorkspace(req: Request, requestedWorkspaceId?: unknown) {
  const workspaceId = typeof requestedWorkspaceId === 'string' ? requestedWorkspaceId : '';
  if (!mongoose.Types.ObjectId.isValid(workspaceId)) {
    throw Object.assign(new Error('A valid workspace is required.'), { status: 400 });
  }
  const membership = await WorkspaceMember.findOne({ workspaceId, userId: req.userId });
  if (!membership || membership.role !== 'owner') {
    throw Object.assign(new Error('Only the workspace owner can manage billing.'), { status: 403 });
  }
  const workspace = await Workspace.findById(workspaceId);
  if (!workspace) throw Object.assign(new Error('Workspace not found.'), { status: 404 });
  return { workspace, membership };
}

async function getOrCreateSubscription(workspaceId: mongoose.Types.ObjectId) {
  return WorkspaceSubscription.findOneAndUpdate(
    { workspaceId },
    { $setOnInsert: { planId: 'free', creditAllowance: FREE_DAILY_CREDITS, status: 'free' } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
}

function selectedStripePrice(planId: BillingPlanId, credits: number): string {
  const tier = findBillingTier(planId, credits);
  const price = tier?.priceEnv ? process.env[tier.priceEnv] : undefined;
  if (!tier || !price) throw Object.assign(new Error(`Stripe price is not configured for ${planId} ${credits}.`), { status: 503 });
  return price;
}

function currentTier(planId: BillingPlanId, credits: number, priceId?: string) {
  return tierForBlockPrice(priceId, credits / BLOCK_SIZE) ?? legacyBillingTier(planId, credits) ?? {
    planId,
    credits,
    monthlyPriceUsd: planId === 'team' ? 10 : planId === 'solo' ? 5 : 0,
  };
}

function billingPlanName(planId: BillingPlanId): string {
  return planId[0].toUpperCase() + planId.slice(1);
}

function billingHistoryStatus(invoice: Stripe.Invoice & Record<string, any>): 'paid' | 'open' | 'failed' | 'void' | 'refunded' {
  if (invoice.status === 'void') return 'void';
  if (invoice.status === 'uncollectible') return 'failed';
  if (invoice.status === 'open') return 'open';
  if (invoice.status === 'paid' || invoice.paid) return 'paid';
  return 'open';
}

async function releaseLegacyStripeSchedule(stripe: Stripe, subscription: Stripe.Subscription) {
  const scheduleId = stripeId(subscription.schedule);
  if (scheduleId) await stripe.subscriptionSchedules.release(scheduleId);
}

export async function getPlans(_req: Request, res: Response) {
  res.json(BILLING_TIERS.map(({ priceEnv: _priceEnv, ...tier }) => ({
    ...tier,
    promotionalCredits: 0,
    totalMonthlyCredits: tier.credits,
  })));
}

export async function getBillingHistory(req: Request, res: Response) {
  try {
    const { workspace } = await ownerWorkspace(req, req.query.workspaceId);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
    let entries: Array<Record<string, any>> = await WorkspaceBillingHistory.find({ workspaceId: workspace._id })
      .sort({ purchasedAt: -1 })
      .limit(limit + 1)
      .lean() as Array<Record<string, any>>;
    // Older paid invoices may predate the local history collection. Read them
    // from Stripe on demand so the owner still gets a useful history view.
    if (entries.length === 0) {
      const subscription = await WorkspaceSubscription.findOne({ workspaceId: workspace._id }).lean();
      if (subscription?.stripeCustomerId && process.env.STRIPE_SECRET_KEY) {
        const stripe = stripeClient();
        const invoices = await stripe.invoices.list({ customer: subscription.stripeCustomerId, limit });
        entries = invoices.data.map((invoice) => {
          const raw = invoice as Stripe.Invoice & Record<string, any>;
          const line = (raw.lines?.data?.[0] ?? {}) as Record<string, any>;
          const priceId = stripeId(line?.pricing?.price_details?.price) ?? stripeId(line?.price);
          const tier = tierForBlockPrice(priceId, line.quantity ?? 1);
          const metadata = raw.metadata ?? {};
          const metadataPlan = typeof metadata.planId === 'string' ? metadata.planId : '';
          const planId = (['free', 'solo', 'team'] as string[]).includes(metadataPlan) ? metadataPlan as BillingPlanId : tier?.planId ?? subscription.planId;
          const creditAllowance = Number(metadata.creditAllowance) > 0 ? Number(metadata.creditAllowance) : tier?.credits ?? subscription.creditAllowance;
          const periodStart = toDate(line?.period?.start);
          const periodEnd = toDate(line?.period?.end);
          return {
            _id: raw.id,
            stripeInvoiceId: raw.id,
            planId,
            creditAllowance,
            // Historical invoices do not always carry the original credit
            // metadata; the matched catalog allowance is the best exact
            // representation of the credits purchased for that invoice.
            creditsGranted: creditAllowance,
            amountPaidMinor: Math.max(0, Number(raw.amount_paid ?? raw.total ?? 0)),
            currency: String(raw.currency ?? 'usd'),
            status: billingHistoryStatus(raw),
            purchasedAt: toDate(raw.status_transitions?.paid_at) ?? toDate(raw.created) ?? new Date(),
            periodStart,
            periodEnd,
            invoiceUrl: raw.hosted_invoice_url ?? undefined,
          };
        });
      }
    }
    const hasMore = entries.length > limit;
    const visible = hasMore ? entries.slice(0, limit) : entries;
    res.json({
      entries: visible.map((entry) => ({
        id: String(entry._id),
        stripeInvoiceId: entry.stripeInvoiceId ?? null,
        planId: entry.planId,
        planName: billingPlanName(entry.planId),
        creditAllowance: entry.creditAllowance,
        creditsGranted: entry.creditsGranted ?? null,
        amountPaidMinor: entry.amountPaidMinor,
        currency: entry.currency,
        status: entry.status,
        purchasedAt: entry.purchasedAt.toISOString(),
        periodStart: entry.periodStart?.toISOString() ?? null,
        periodEnd: entry.periodEnd?.toISOString() ?? null,
        invoiceUrl: entry.invoiceUrl ?? null,
      })),
      nextCursor: hasMore ? String(visible[visible.length - 1]?._id ?? '') : null,
    });
  } catch (error: any) {
    res.status(error?.status ?? 500).json({ error: error?.message ?? 'Unable to load billing history.' });
  }
}

export async function getSummary(req: Request, res: Response) {
  const startedAt = Date.now();
  const requestedWorkspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : 'missing';
  try {
    const { workspace } = await ownerWorkspace(req, req.query.workspaceId);
    const subscription = await getOrCreateSubscription(workspace._id);
    if (subscription.planId === 'free') await ensureDailyCredits(workspace._id);
    else await ensureCreditLedger(workspace._id);
    await expireCredits(workspace._id);
    const now = new Date();
    const periodStart = subscription.periodStart ?? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const promotionWindowStart = periodStart < monthStart ? periodStart : monthStart;
    // Reconciliation above is intentionally awaited once. These are independent
    // read-only projections; fan them out so the plan cards do not wait on each
    // aggregation in sequence. getCreditBuckets normally reconciles expiry too,
    // but that work has already completed for this summary request.
    const [refreshed, consumed, daily, buckets, promotionGrant] = await Promise.all([
      Workspace.findById(workspace._id).lean(),
      CreditTransaction.aggregate<{ total: number }>([
        { $match: { workspaceId: workspace._id, type: 'consume', createdAt: { $gte: periodStart } } },
        { $group: { _id: null, total: { $sum: { $abs: '$amount' } } } },
      ]),
      CreditTransaction.aggregate<{ _id: string; credits: number }>([
        { $match: { workspaceId: workspace._id, type: 'consume', createdAt: { $gte: new Date(Date.now() - 30 * 86400_000) } } },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' } }, credits: { $sum: { $abs: '$amount' } } } },
        { $sort: { _id: 1 } },
      ]),
      getCreditBuckets(workspace._id, { skipExpiry: true }),
      CreditGrant.findOne({ workspaceId: workspace._id, source: 'promotion', grantedAt: { $gte: promotionWindowStart } })
        .select('amount').sort({ grantedAt: -1 }).lean(),
    ]);
    const used = consumed[0]?.total ?? 0;
    const creditAllowance = subscription.planId === 'free' ? FREE_DAILY_CREDITS : subscription.creditAllowance;
    const promotionalAllowance = subscription.planId === 'free' ? 0 : Math.min(MONTHLY_PROMOTIONAL_CREDITS, promotionGrant?.amount ?? 0);
    console.info(`[Billing] summary workspace=${workspace._id.toString()} durationMs=${Date.now() - startedAt}`);
    res.json({
      planId: subscription.planId,
      planName: subscription.planId[0].toUpperCase() + subscription.planId.slice(1),
      status: subscription.status,
      periodStart: subscription.periodStart?.toISOString() ?? null,
      periodEnd: subscription.periodEnd?.toISOString() ?? null,
      pendingChange: subscription.pendingChange ? {
        planId: subscription.pendingChange.planId,
        creditAllowance: subscription.pendingChange.planId === 'free' ? FREE_DAILY_CREDITS : subscription.pendingChange.creditAllowance,
        effectiveAt: subscription.pendingChange.effectiveAt.toISOString(),
        kind: subscription.pendingChange.kind,
      } : null,
      usage: [{ id: 'credits-used', label: 'Credits used', used, limit: creditAllowance + promotionalAllowance, unit: 'credits' }],
      creditPeriod: subscription.planId === 'free' ? 'daily' : 'monthly',
      creditAllowance,
      promotionalCreditAllowance: promotionalAllowance,
      creditsUsed: used,
      creditsRemaining: Math.max(0, refreshed?.creditsBalance ?? 0),
      creditsReserved: Math.max(0, refreshed?.reservedCredits ?? 0),
      dailyCreditAllowance: subscription.planId === 'free' ? FREE_DAILY_CREDITS : null,
      creditsUsedToday: subscription.planId === 'free' ? used : null,
      creditsRemainingToday: subscription.planId === 'free' ? Math.max(0, refreshed?.creditsBalance ?? 0) : null,
      dailyUsage: daily.map((entry) => ({ date: entry._id, credits: entry.credits })),
      creditBuckets: buckets,
    });
  } catch (error: any) {
    console.error(`[Billing] summary failed workspace=${requestedWorkspaceId} durationMs=${Date.now() - startedAt}`, error);
    res.status(error?.status ?? 500).json({ error: error?.message ?? 'Unable to load billing.' });
  }
}

export async function getUsageReport(req: Request, res: Response) {
  try {
    const { workspace } = await ownerWorkspace(req, req.query.workspaceId);
    const start = typeof req.query.start === 'string' ? new Date(req.query.start) : new Date(Date.now() - 30 * 86400_000);
    const end = typeof req.query.end === 'string' ? new Date(req.query.end) : new Date();
    const memberId = typeof req.query.memberId === 'string' ? req.query.memberId : undefined;
    const projectId = typeof req.query.projectId === 'string' && mongoose.Types.ObjectId.isValid(req.query.projectId)
      ? new mongoose.Types.ObjectId(req.query.projectId)
      : undefined;
    const source = typeof req.query.source === 'string' ? req.query.source : undefined;
    const transactionMatch: Record<string, unknown> = {
      workspaceId: workspace._id,
      type: 'consume',
      providerMode: { $ne: 'byok' },
      createdAt: { $gte: start, $lte: end },
    };
    if (memberId) transactionMatch.memberId = memberId;
    if (projectId) transactionMatch.projectId = projectId;
    const platform = await CreditTransaction.aggregate([
      { $match: transactionMatch },
      { $lookup: { from: 'creditgrants', localField: 'grantId', foreignField: '_id', as: 'grant' } },
      { $set: { source: { $ifNull: [{ $first: '$grant.source' }, 'unknown'] } } },
      ...(source ? [{ $match: { source } }] : []),
      { $project: { _id: 0, requestId: 1, memberId: 1, projectId: 1, modelName: 1, providerMode: 1, credits: { $abs: '$amount' }, source: 1, estimatedCostUsd: 1, createdAt: 1 } },
      { $sort: { createdAt: -1 } },
      { $limit: 500 },
    ]);
    const byokFilter: Record<string, unknown> = {
      workspaceId: workspace._id,
      providerMode: 'byok',
      type: 'consume',
      createdAt: { $gte: start, $lte: end },
    };
    if (memberId) byokFilter.memberId = memberId;
    if (projectId) byokFilter.projectId = projectId;
    const byok = await CreditTransaction.aggregate([
      { $match: byokFilter },
      { $group: {
        _id: '$requestId',
        requestId: { $first: '$requestId' },
        memberId: { $first: '$memberId' },
        projectId: { $first: '$projectId' },
        modelName: { $first: '$modelName' },
        providerMode: { $first: '$providerMode' },
        credits: { $sum: { $abs: '$amount' } },
        builderRuntimeUsed: { $sum: { $ifNull: ['$builderRuntimeUsed', 0] } },
        timestamp: { $min: '$createdAt' },
      } },
      { $project: { _id: 0 } },
      { $sort: { timestamp: -1 } },
      { $limit: 500 },
    ]);
    res.json({ platform, byok });
  } catch (error: any) {
    res.status(error?.status ?? 500).json({ error: error?.message ?? 'Unable to load usage.' });
  }
}

export async function previewChange(req: Request, res: Response) {
  try {
    const { workspace } = await ownerWorkspace(req, req.body.workspaceId);
    const target = findBillingTier(req.body.planId, Number(req.body.platformCredits));
    if (!target) return res.status(400).json({ error: 'Invalid plan and credit allowance.' });
    const subscription = await getOrCreateSubscription(workspace._id);
    const current = currentTier(subscription.planId, subscription.creditAllowance, subscription.stripePriceId);
    const immediate = isImmediateUpgrade(current, target);
    const secondsInPeriod = subscription.periodStart && subscription.periodEnd
      ? Math.max(1, (subscription.periodEnd.getTime() - subscription.periodStart.getTime()) / 1000)
      : 30 * 86400;
    const secondsRemaining = subscription.periodEnd
      ? Math.max(0, (subscription.periodEnd.getTime() - Date.now()) / 1000)
      : secondsInPeriod;
    const activationCredits = target.credits;
    const estimate = !immediate ? 0 : subscription.planId === 'free'
      ? target.monthlyPriceUsd
      : Math.max(0, (target.monthlyPriceUsd - current.monthlyPriceUsd) * (secondsRemaining / secondsInPeriod));
    res.json({
      changeType: immediate ? (subscription.planId === 'free' ? 'activation' : 'upgrade') : 'downgrade',
      effective: immediate ? 'immediately_after_payment' : 'period_end',
      chargeTodayEstimateUsd: Math.round(estimate * 100) / 100,
      creditsAdded: immediate
        ? (subscription.planId === 'free' ? activationCredits : upgradeCreditDelta(subscription.creditAllowance, target.credits))
        : 0,
      newBalance: Math.max(0, workspace.creditsBalance) + (immediate
        ? (subscription.planId === 'free' ? activationCredits : upgradeCreditDelta(subscription.creditAllowance, target.credits))
        : 0),
      nextRenewalAt: subscription.periodEnd?.toISOString() ?? null,
      teamFeaturesActivate: target.planId === 'team' && immediate,
      note: immediate
        ? 'Stripe calculates the exact charge at confirmation.'
        : 'The change takes effect at the end of your current billing period.',
    });
  } catch (error: any) {
    res.status(error?.status ?? 500).json({ error: error?.message ?? 'Unable to preview this change.' });
  }
}

export async function checkout(req: Request, res: Response) {
  try {
    const { workspace } = await ownerWorkspace(req, req.body.workspaceId);
    const target = findBillingTier(req.body.planId, Number(req.body.platformCredits));
    if (!target) return res.status(400).json({ error: 'Invalid plan and credit allowance.' });
    const subscription = await getOrCreateSubscription(workspace._id);
    const current = currentTier(subscription.planId, subscription.creditAllowance, subscription.stripePriceId);
    const stripe = stripeClient();
    const origin = getAppOrigin();

    if (target.planId === 'free') {
      if (subscription.stripeSubscriptionId) {
        const currentStripeSubscription = await stripe.subscriptions.retrieve(subscription.stripeSubscriptionId);
        await releaseLegacyStripeSchedule(stripe, currentStripeSubscription);
        await stripe.subscriptions.update(subscription.stripeSubscriptionId, { cancel_at_period_end: true });
      }
      subscription.pendingChange = {
        planId: 'free', creditAllowance: FREE_DAILY_CREDITS,
        effectiveAt: subscription.periodEnd ?? new Date(), kind: 'cancellation',
      };
      await subscription.save();
      return res.json({ url: `${origin}/settings/billing?change=scheduled`, scheduled: true });
    }

    const priceId = selectedStripePrice(target.planId, target.credits);
    if (!subscription.stripeSubscriptionId || subscription.planId === 'free') {
      const adsCheckoutId = await saveAdsCheckout(req, workspace._id)
        .catch(() => { console.warn('[Ads conversions] Could not record checkout attribution'); return undefined; });
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        // Production uses standard Checkout even if the Stripe account defaults to Managed Payments.
        ...(expectedStripeLivemode() ? { managed_payments: { enabled: false } } : {}),
        customer: subscription.stripeCustomerId,
        customer_email: subscription.stripeCustomerId ? undefined : req.userEmail,
        line_items: [{ price: priceId, quantity: target.credits / BLOCK_SIZE }],
        success_url: `${origin}/settings/billing?checkout=success`,
        cancel_url: `${origin}/settings/billing?checkout=cancelled`,
        client_reference_id: workspace._id.toString(),
        metadata: { workspaceId: workspace._id.toString(), planId: target.planId, creditAllowance: String(target.credits) },
        subscription_data: { metadata: {
          subscriberId: req.userId!, workspaceId: workspace._id.toString(), planId: target.planId,
          creditAllowance: String(target.credits), changeKind: 'activation',
          ...(adsCheckoutId ? { adsCheckoutId } : {}),
        } },
      });
      return res.json({ url: session.url });
    }

    const stripeSubscription = await stripe.subscriptions.retrieve(subscription.stripeSubscriptionId);
    await releaseLegacyStripeSchedule(stripe, stripeSubscription);
    const itemId = stripeSubscription.items.data[0]?.id;
    if (!itemId) throw new Error('Stripe subscription item was not found.');
    const immediate = isImmediateUpgrade(current, target);

    if (!immediate) {
      await stripe.subscriptions.update(subscription.stripeSubscriptionId, {
        items: [{ id: itemId, price: priceId, quantity: target.credits / BLOCK_SIZE }],
        proration_behavior: 'none',
        metadata: {
          workspaceId: workspace._id.toString(), planId: target.planId,
          creditAllowance: String(target.credits), changeKind: 'downgrade',
          changeEffectiveAt: (subscription.periodEnd ?? new Date()).toISOString(),
        },
      });
      subscription.pendingChange = {
        planId: target.planId, creditAllowance: target.credits, stripePriceId: priceId,
        effectiveAt: subscription.periodEnd ?? new Date(), kind: 'downgrade',
      };
      await subscription.save();
      return res.json({ url: `${origin}/settings/billing?change=scheduled`, scheduled: true });
    }

    subscription.pendingChange = {
      planId: target.planId, creditAllowance: target.credits, stripePriceId: priceId,
      effectiveAt: new Date(), kind: 'upgrade',
    };
    await subscription.save();
    let updated: Stripe.Subscription;
    try {
      updated = await stripe.subscriptions.update(subscription.stripeSubscriptionId, {
        items: [{ id: itemId, price: priceId, quantity: target.credits / BLOCK_SIZE }],
        proration_behavior: 'always_invoice',
        payment_behavior: 'pending_if_incomplete',
        metadata: {
          workspaceId: workspace._id.toString(), planId: target.planId,
          creditAllowance: String(target.credits), changeKind: 'upgrade',
          previousAllowance: String(subscription.creditAllowance),
        },
        expand: ['latest_invoice'],
      });
    } catch (error) {
      await WorkspaceSubscription.updateOne(
        { _id: subscription._id, 'pendingChange.kind': 'upgrade' },
        { $unset: { pendingChange: 1 } },
      );
      throw error;
    }
    const invoice = typeof updated.latest_invoice === 'object' ? updated.latest_invoice as Stripe.Invoice : null;
    if (invoice?.id) {
      await WorkspaceSubscription.updateOne(
        { _id: subscription._id, 'pendingChange.kind': 'upgrade' },
        { $set: { 'pendingChange.stripeInvoiceId': invoice.id } },
      );
    }
    res.json({ url: invoice?.hosted_invoice_url ?? `${origin}/settings/billing?change=pending` });
  } catch (error: any) {
    res.status(error?.status ?? 500).json({ error: error?.message ?? 'Unable to start checkout.' });
  }
}

export async function cancelScheduledChange(req: Request, res: Response) {
  try {
    const { workspace } = await ownerWorkspace(req, req.body.workspaceId);
    const subscription = await getOrCreateSubscription(workspace._id);
    const pending = subscription.pendingChange;
    if (!pending || !['cancellation', 'downgrade'].includes(pending.kind)) {
      return res.json({ canceled: false });
    }

    if (subscription.stripeSubscriptionId) {
      const stripe = stripeClient();
      const stripeSubscription = await stripe.subscriptions.retrieve(subscription.stripeSubscriptionId);
      await releaseLegacyStripeSchedule(stripe, stripeSubscription);
      const itemId = stripeSubscription.items.data[0]?.id;
      const restorePrice = pending.kind === 'downgrade' ? subscription.stripePriceId : undefined;
      if (!itemId) throw new Error('Stripe subscription item was not found.');
      await stripe.subscriptions.update(subscription.stripeSubscriptionId, {
        cancel_at_period_end: false,
        ...(restorePrice
          ? { items: [{ id: itemId, price: restorePrice, quantity: tierForBlockPrice(restorePrice, 1) ? subscription.creditAllowance / BLOCK_SIZE : 1 }], proration_behavior: 'none' as const }
          : {}),
        metadata: {
          workspaceId: workspace._id.toString(),
          planId: subscription.planId,
          creditAllowance: String(subscription.creditAllowance),
          changeKind: 'current',
          changeEffectiveAt: '',
        },
      });
    }
    subscription.pendingChange = undefined;
    await subscription.save();
    return res.json({ canceled: true });
  } catch (error: any) {
    return res.status(error?.status ?? 500).json({ error: error?.message ?? 'Unable to cancel the scheduled change.' });
  }
}

async function activatePaidInvoice(invoice: Stripe.Invoice & Record<string, any>, eventId: string) {
  const stripe = stripeClient();
  const stripeSubscriptionId = stripeId(invoice.subscription) ?? stripeId(invoice.parent?.subscription_details?.subscription);
  if (!stripeSubscriptionId) return;
  const stripeSubscription = await stripe.subscriptions.retrieve(stripeSubscriptionId);
  await releaseLegacyStripeSchedule(stripe, stripeSubscription);
  const metadata = stripeSubscription.metadata;
  const workspaceId = metadata.workspaceId;
  if (!workspaceId) return;
  const subscription = await getOrCreateSubscription(new mongoose.Types.ObjectId(workspaceId));
  const requestedAllowance = Number(metadata.creditAllowance);
  const effectiveAllowance = requestedAllowance > 0 ? requestedAllowance : subscription.creditAllowance;
  // Read the paid invoice line rather than a subsequent change to the live subscription.
  const paidLine = [...(invoice.lines?.data ?? [])].reverse().find(line => line.amount >= 0 &&
    (line.pricing?.price_details?.price || (line as any).price));
  const invoicedPrice = stripeId(paidLine?.pricing?.price_details?.price) ?? stripeId((paidLine as any)?.price);
  const item = stripeSubscription.items.data[0];
  const priceId = invoicedPrice ?? item?.price.id;
  const quantity = paidLine?.quantity ?? item?.quantity ?? 1;
  const blockTier = tierForBlockPrice(priceId, quantity);
  if (!blockTier && tierForBlockPrice(priceId, 1)) throw new Error('Unsupported billed credit quantity.');
  const paidMetadata = invoice.parent?.subscription_details?.metadata ?? metadata;
  const target = blockTier ?? legacyBillingTier((paidMetadata.planId ?? metadata.planId) as BillingPlanId,
    Number(paidMetadata.creditAllowance) || effectiveAllowance);
  if (!target) return;
  const pending = subscription.pendingChange;
  const changeKind = pending?.kind ?? metadata.changeKind;
  const previousAllowance = pending?.kind === 'upgrade'
    ? subscription.creditAllowance
    : Number(metadata.previousAllowance ?? subscription.creditAllowance);
  const stripeItem = stripeSubscription.items.data[0];
  const periodStart = toDate(stripeItem?.current_period_start) ?? new Date();
  const periodEnd = toDate(stripeItem?.current_period_end) ?? new Date(Date.now() + 30 * 86400_000);
  const downgradeEffectiveAt = pending?.kind === 'downgrade'
    ? pending.effectiveAt
    : metadata.changeEffectiveAt ? new Date(metadata.changeEffectiveAt) : undefined;
  if (changeKind === 'downgrade' && downgradeEffectiveAt && periodStart < downgradeEffectiveAt) {
    console.info(`[Billing] Ignoring invoice ${invoice.id} until scheduled downgrade ${downgradeEffectiveAt.toISOString()}.`);
    return;
  }
  await expireCredits(workspaceId);

  const { purchased: amount, promotional: promotionalCredits } = invoiceCreditAmounts(
    target.planId, target.credits, previousAllowance, changeKind, invoice.billing_reason, !blockTier,
  );
  const source: 'monthly' | 'upgrade_delta' = changeKind === 'upgrade' && invoice.billing_reason !== 'subscription_cycle'
    ? 'upgrade_delta' : 'monthly';
  const purchasedAt = toDate(invoice.status_transitions?.paid_at) ?? new Date();
  await grantCredits({
    workspaceId,
    source,
    amount,
    grantedAt: purchasedAt,
    expiresAt: purchasedCreditExpiresAt(purchasedAt),
    grantKey: `stripe:${eventId}`,
    stripeEventId: eventId,
    metadata: {
      invoiceId: invoice.id,
      planId: target.planId,
      allowance: target.credits,
      catalogVersion: blockTier ? "blocks-v4" : "legacy",
      rolloverMonths: 2,
    },
  });

  // Cap the promotion at one grant per workspace and UTC calendar month.
  // Prorated upgrades only receive the purchased allowance delta.
  let promotionGrantedForInvoice = 0;
  if (promotionalCredits > 0) {
    const grant = await grantCredits({
      workspaceId,
      source: 'promotion',
      amount: promotionalCredits,
      grantedAt: purchasedAt,
      expiresAt: purchasedCreditExpiresAt(purchasedAt),
      grantKey: monthlyPromotionGrantKey(workspaceId, purchasedAt),
      stripeEventId: eventId,
      metadata: { invoiceId: invoice.id, planId: target.planId, promotion: 'monthly-credits' },
    });
    if (grant?.metadata?.invoiceId === invoice.id) promotionGrantedForInvoice = promotionalCredits;
  }

  await WorkspaceBillingHistory.findOneAndUpdate(
    { stripeInvoiceId: invoice.id },
    {
      workspaceId,
      stripeInvoiceId: invoice.id,
      stripeSubscriptionId: stripeSubscriptionId,
      planId: target.planId,
      creditAllowance: target.credits,
      creditsGranted: amount + promotionGrantedForInvoice,
      amountPaidMinor: Math.max(0, Number(invoice.amount_paid ?? invoice.total ?? 0)),
      billingReason: invoice.billing_reason ?? undefined,
      subscriberId: paidMetadata.subscriberId ?? metadata.subscriberId,
      currency: String(invoice.currency ?? 'usd'),
      status: billingHistoryStatus(invoice),
      purchasedAt,
      periodStart,
      periodEnd,
      invoiceUrl: invoice.hosted_invoice_url ?? undefined,
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );

  await rewardPaidReferral({
    subscriberId: paidMetadata.subscriberId ?? metadata.subscriberId, workspaceId,
    subscriptionId: stripeSubscriptionId, invoiceId: invoice.id, reason: invoice.billing_reason,
    amountPaid: invoice.amount_paid, periodStart: paidLine?.period?.start,
  });

  const previousPlan = subscription.planId;
  subscription.planId = target.planId;
  subscription.creditAllowance = target.credits;
  subscription.status = 'active';
  subscription.stripeSubscriptionId = stripeSubscriptionId;
  subscription.stripeCustomerId = typeof invoice.customer === 'string' ? invoice.customer : subscription.stripeCustomerId;
  subscription.stripePriceId = stripeSubscription.items.data[0]?.price.id;
  subscription.periodStart = periodStart;
  subscription.periodEnd = periodEnd;
  subscription.pendingChange = undefined;
  await subscription.save();
  await WorkspaceMember.updateMany({ workspaceId }, { $set: { creditsConsumed: 0 } });
  if (previousPlan === 'team' && target.planId !== 'team') {
    await WorkspaceMember.updateMany({ workspaceId, role: { $ne: 'owner' } }, { $set: { role: 'viewer' } });
  }
  await queueAdsPurchase({
    checkoutId: paidMetadata.adsCheckoutId ?? metadata.adsCheckoutId,
    workspaceId, invoiceId: invoice.id, amountMinor: invoice.amount_paid ?? 0,
    currency: invoice.currency ?? 'usd', paidAt: purchasedAt, plan: target.planId,
  }).catch(() => console.warn('[Ads conversions] Could not record purchase'));
}

export async function stripeWebhook(req: Request, res: Response) {
  const signature = req.headers['stripe-signature'];
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!signature || Array.isArray(signature) || !secret) return res.status(503).send('Stripe webhook is not configured.');
  let event: Stripe.Event;
  try {
    event = stripeClient().webhooks.constructEvent(req.body, signature, secret);
    assertStripeObjectMode(event);
  } catch (error: any) {
    return res.status(400).send('Stripe webhook signature or environment verification failed.');
  }
  try {
    if (event.type === 'invoice.paid') {
      await activatePaidInvoice(event.data.object as Stripe.Invoice & Record<string, any>, event.id);
    } else if (event.type === 'invoice.payment_failed') {
      const invoice = event.data.object as Stripe.Invoice & Record<string, any>;
      const id = stripeId(invoice.subscription) ?? stripeId(invoice.parent?.subscription_details?.subscription);
      if (id) await WorkspaceSubscription.updateOne({ stripeSubscriptionId: id }, { $set: { status: 'past_due' } });
    } else if (event.type === 'customer.subscription.deleted') {
      const deleted = event.data.object as Stripe.Subscription;
      const subscription = await WorkspaceSubscription.findOne({ stripeSubscriptionId: deleted.id });
      if (subscription) {
        subscription.planId = 'free';
        subscription.creditAllowance = FREE_DAILY_CREDITS;
        subscription.status = 'canceled';
        subscription.pendingChange = undefined;
        await subscription.save();
        await WorkspaceMember.updateMany(
          { workspaceId: subscription.workspaceId, role: { $ne: 'owner' } },
          { $set: { role: 'viewer' } },
        );
        await ensureDailyCredits(subscription.workspaceId);
      }
    }
    res.json({ received: true });
  } catch (error) {
    console.error('[BillingWebhook] Failed to process Stripe event:', error);
    res.status(500).json({ error: 'Webhook processing failed.' });
  }
}
