import { createHash, randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { parseCookie } from 'cookie';
import mongoose, { Schema } from 'mongoose';
import WorkspaceBillingHistory from '../models/WorkspaceBillingHistory.mongoose.js';

const origin = 'https://builder.example.com';
const cookie = '__Host-bump_ads_context';
function measurementId() { return process.env.BUMP_GA4_MEASUREMENT_ID?.trim() || ''; }
const day = 86_400_000;

type Attribution = { consentId: string; clientId: string; sessionId: number };
type Purchase = { value: number; currency: string; transaction_id: string; plan: string };

const attribution = new Schema<Attribution>({
  consentId: { type: String, required: true },
  clientId: { type: String, required: true },
  sessionId: { type: Number, required: true },
}, { _id: false });

const checkoutSchema = new Schema({
  _id: String,
  workspaceId: Schema.Types.ObjectId,
  context: attribution,
  revoked: Boolean,
  expiresAt: { type: Date, expires: 0 },
}, { versionKey: false });
checkoutSchema.index({ 'context.consentId': 1 });

const conversionSchema = new Schema({
  _id: String,
  name: { type: String, enum: ['sign_up', 'purchase'], required: true },
  context: attribution,
  purchase: { value: Number, currency: String, transaction_id: String, plan: String },
  occurredAt: Date,
  dueAt: Date,
  sentAt: Date,
  revoked: Boolean,
  expiresAt: { type: Date, expires: 0 },
}, { versionKey: false });
conversionSchema.index({ dueAt: 1 });
conversionSchema.index({ 'context.consentId': 1 });

const CheckoutContext = mongoose.models.PlatformAdCheckout || mongoose.model('PlatformAdCheckout', checkoutSchema);
const Conversion = mongoose.models.PlatformAdConversion || mongoose.model('PlatformAdConversion', conversionSchema);

function apiSecret() {
  return measurementId() && process.env.BUMPAI_ENVIRONMENT === 'prod' ? process.env.BUMP_GA4_API_SECRET?.trim() : undefined;
}

export function adMeasurementAvailable() {
  return Boolean(apiSecret());
}

function parseAttribution(header: string): Attribution | undefined {
  const value = parseCookie(header)[cookie];
  const match = value?.match(/^([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})_(\d{1,20}\.\d{1,20})_(\d{9,12})$/);
  if (!match) return;
  const sessionId = Number(match[3]);
  const secondsAgo = Math.floor(Date.now() / 1000) - sessionId;
  if (secondsAgo < -300 || secondsAgo > 30 * day / 1000) return;
  return { consentId: match[1], clientId: match[2], sessionId };
}

function adAttribution(req: Request) {
  return req.get('Sec-GPC') === '1' ? undefined : parseAttribution(req.get('Cookie') || '');
}

export async function revokeAdAttribution(req: Request, res: Response) {
  if (req.get('Origin') !== origin) return res.sendStatus(403);
  // A browser may withdraw even when it has just enabled Global Privacy Control.
  const context = parseAttribution(req.get('Cookie') || '');
  if (context) {
    const filter = { 'context.consentId': context.consentId };
    await Promise.all([
      CheckoutContext.updateMany(filter, { $set: { revoked: true } }),
      Conversion.updateMany({ ...filter, sentAt: null }, { $set: { revoked: true } }),
    ]);
  }
  return res.sendStatus(204);
}

async function queueConversion(name: 'sign_up' | 'purchase', source: string, context: Attribution, occurredAt: Date, purchase?: Purchase) {
  const _id = createHash('sha256').update(name + ':' + source).digest('hex');
  try {
    await Conversion.updateOne({ _id }, { $setOnInsert: {
      name, context, occurredAt, purchase, dueAt: new Date(), expiresAt: new Date(Date.now() + 30 * day),
    } }, { upsert: true });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
  }
}

export async function queueAdsSignup(req: Request, profileId: string, createdAt: Date) {
  if (!apiSecret()) return;
  const context = adAttribution(req);
  if (context) await queueConversion('sign_up', profileId, context, createdAt);
}

export async function saveAdsCheckout(req: Request, workspaceId: mongoose.Types.ObjectId) {
  if (!apiSecret()) return;
  const context = adAttribution(req);
  if (!context) return;
  const id = randomUUID();
  await CheckoutContext.create({ _id: id, workspaceId, context, expiresAt: new Date(Date.now() + 30 * day) });
  return id;
}

export function paidConversionValue(amountMinor: number, currencyCode: string) {
  const currency = currencyCode.toUpperCase();
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !/^[A-Z]{3}$/.test(currency)) return;
  const fractionDigits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  return { value: amountMinor / 10 ** fractionDigits, currency };
}

export async function queueAdsPurchase(input: {
  checkoutId?: string; workspaceId: string; invoiceId: string;
  amountMinor: number; currency: string; paidAt: Date; plan: string;
}) {
  if (!apiSecret() || !input.checkoutId) return;
  const payment = paidConversionValue(input.amountMinor, input.currency);
  if (!payment) return;
  const context = await CheckoutContext.findOne({
    _id: input.checkoutId, workspaceId: input.workspaceId, revoked: { $ne: true }, expiresAt: { $gt: new Date() },
  }).lean<{ context: Attribution }>();
  if (!context || await WorkspaceBillingHistory.exists({
    workspaceId: input.workspaceId, status: 'paid', amountPaidMinor: { $gt: 0 },
    stripeInvoiceId: { $ne: input.invoiceId }, purchasedAt: { $lte: input.paidAt },
  })) return;
  const transaction_id = createHash('sha256').update('bump-first-subscription:' + input.workspaceId).digest('hex').slice(0, 32);
  await queueConversion('purchase', input.workspaceId, context.context, input.paidAt,
    { ...payment, transaction_id, plan: input.plan });
}

export function measurementPayload(event: {
  _id: string; name: 'sign_up' | 'purchase'; context: Attribution; occurredAt: Date; purchase?: Purchase;
}) {
  const purchase = event.name === 'purchase' ? event.purchase : undefined;
  const params = {
    session_id: event.context.sessionId,
    engagement_time_msec: 1,
    event_id: event._id.slice(0, 32),
    ...(purchase ? { value: purchase.value, currency: purchase.currency, transaction_id: purchase.transaction_id } : {}),
  };
  return {
    client_id: event.context.clientId,
    timestamp_micros: +event.occurredAt * 1000,
    consent: { ad_user_data: 'GRANTED', ad_personalization: 'DENIED' },
    events: [{ name: event.name, params: purchase ? {
      ...params, items: [{ item_id: purchase.plan, item_name: 'Bump AI ' + purchase.plan, price: purchase.value, quantity: 1 }],
    } : params }],
  };
}

export function startAdConversionDelivery() {
  const secret = apiSecret();
  if (!secret) return () => {};
  const url = new URL('https://www.google-analytics.com/mp/collect');
  url.search = new URLSearchParams({ measurement_id: measurementId(), api_secret: secret }).toString();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function deliver() {
    try {
      for (let n = 0; n < 15 && !stopped; n++) {
        const now = new Date();
        const event = await Conversion.findOneAndUpdate({
          sentAt: null, revoked: { $ne: true }, dueAt: { $lte: now },
          occurredAt: { $gt: new Date(+now - 70 * 60 * 60 * 1000) },
        }, { $set: { dueAt: new Date(+now + 60_000) } }, { returnDocument: 'after', sort: { dueAt: 1 } }).lean();
        if (!event) break;
        if (!await Conversion.exists({ _id: event._id, revoked: { $ne: true } })) continue;
        const response = await fetch(url, { method: 'POST', redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(measurementPayload(event)),
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) {
          console.warn('[Ads conversions] Delivery returned HTTP', response.status);
          break;
        }
        await Conversion.updateOne({ _id: event._id }, { $set: { sentAt: new Date() } });
      }
    } catch {
      console.warn('[Ads conversions] Delivery will retry');
    } finally {
      if (!stopped) timer = setTimeout(deliver, 15_000).unref();
    }
  }
  void deliver();
  return () => { stopped = true; clearTimeout(timer); };
}
