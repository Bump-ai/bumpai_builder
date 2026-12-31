import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import WorkspaceBillingHistory from '../models/WorkspaceBillingHistory.mongoose.js';
import {
  queueAdsPurchase, queueAdsSignup, revokeAdAttribution, saveAdsCheckout, startAdConversionDelivery,
} from '../services/platformAdConversions.js';

const origin = 'https://builder.example.com';

test('the web tag allows click IDs only with ad consent and excludes other query values', () => {
  const html = readFileSync(new URL('../../public/site-analytics.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]+)<\/script>/)?.[1] ?? '';
  assert.ok(script);
  const consentId = randomUUID();
  const parent = {};
  const commands: unknown[][] = [];
  let receive: (event: Record<string, unknown>) => void = () => assert.fail('No page listener');
  const window = {
    addEventListener(_: string, listener: typeof receive) { receive = listener; },
    set dataLayer(_: unknown) {},
    get dataLayer() {
      return { push(args: ArrayLike<unknown>) {
        const command = Array.from(args);
        commands.push(command);
        if (command[0] === 'get') {
          (command[3] as (value: string) => void)(command[2] === 'client_id' ? '12345678.34567890' : '1795900000');
        }
      } };
    },
  };
  const document = { cookie: '', createElement: () => ({}), head: { append() {} } };
  function loadFrame() {
    commands.length = 0;
    assert.ok(script.includes('const id = "";'));
    runInNewContext(script.replace('const id = "";', 'const id = "G-EXAMPLE123";'), {
      window, parent, document, URL, location: { origin }, navigator: {},
      localStorage: { getItem: (key: string) => key === 'bump-analytics-consent' ? 'allowed' : consentId },
    });
  }
  loadFrame();
  const data = { page: '/projects/builder', clicks: { gclid: 'example_click_id', token: 'private_data' } };
  receive({ source: parent, origin, data });
  assert.equal((commands.at(-1)?.[2] as { page_location: string }).page_location, origin + '/projects/builder');
  assert.equal(document.cookie, '');
  loadFrame();
  receive({ source: parent, origin, data: { ...data, adConsent: consentId } });
  const views = commands.filter(command => command[0] === 'event');
  assert.equal((views.at(-1)?.[2] as { page_location: string }).page_location, origin + '/projects/builder?gclid=example_click_id');
  assert.match(document.cookie, /^__Host-bump_ads_context=/);
});

const port = process.env.BILLING_TEST_MONGO_PORT;
test('sends one signup and paid workspace conversion and suppresses zero payments, renewals, and withdrawals',
  { skip: !port, timeout: 30_000 }, async t => {
    await mongoose.connect(`mongodb://127.0.0.1:${port}/bump_ads_test_${randomUUID().replaceAll('-', '')}?directConnection=true`);
    t.after(async () => {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    });
    const previousMeasurementId = process.env.BUMP_GA4_MEASUREMENT_ID;
    const previousEnv = { environment: process.env.BUMPAI_ENVIRONMENT, secret: process.env.BUMP_GA4_API_SECRET };
    process.env.BUMPAI_ENVIRONMENT = 'prod';
    process.env.BUMP_GA4_API_SECRET = 'local-test-only';
    process.env.BUMP_GA4_MEASUREMENT_ID = 'G-EXAMPLE123';
    t.after(() => {
      if (previousMeasurementId === undefined) delete process.env.BUMP_GA4_MEASUREMENT_ID;
      else process.env.BUMP_GA4_MEASUREMENT_ID = previousMeasurementId;
      if (previousEnv.environment === undefined) delete process.env.BUMPAI_ENVIRONMENT;
      else process.env.BUMPAI_ENVIRONMENT = previousEnv.environment;
      if (previousEnv.secret === undefined) delete process.env.BUMP_GA4_API_SECRET;
      else process.env.BUMP_GA4_API_SECRET = previousEnv.secret;
    });
    const now = new Date();
    const sessionId = Math.floor(+now / 1000);
    function request(consentId?: string, gpc = false) {
      const headers = {
        Cookie: consentId ? `__Host-bump_ads_context=${consentId}_12345678.34567890_${sessionId}` : '',
        Origin: origin,
        'Sec-GPC': gpc ? '1' : undefined,
      };
      return { get: (key: keyof typeof headers) => headers[key] } as Request;
    }
    const attributed = request(randomUUID());
    const withdrawn = request(randomUUID());
    const workspace = new mongoose.Types.ObjectId();
    const oldWorkspace = new mongoose.Types.ObjectId();
    const checkoutId = await saveAdsCheckout(attributed, workspace);
    const renewalCheckout = await saveAdsCheckout(attributed, oldWorkspace);
    const revokedWorkspace = new mongoose.Types.ObjectId();
    const revokedCheckout = await saveAdsCheckout(withdrawn, revokedWorkspace);
    assert.ok(checkoutId && renewalCheckout && revokedCheckout);

    const signup = randomUUID();
    await Promise.all([queueAdsSignup(attributed, signup, now), queueAdsSignup(attributed, signup, now)]);
    await queueAdsSignup(request(), randomUUID(), now);
    await queueAdsSignup(request(randomUUID(), true), randomUUID(), now);
    await queueAdsSignup(withdrawn, randomUUID(), now);
    await revokeAdAttribution(withdrawn, { sendStatus(status: number) { assert.equal(status, 204); } } as Response);

    const invoice = { invoiceId: 'invoice_first', amountMinor: 2500, currency: 'usd', paidAt: now, plan: 'solo' };
    await WorkspaceBillingHistory.create({
      workspaceId: oldWorkspace, stripeInvoiceId: 'invoice_old', amountPaidMinor: 2500, planId: 'solo',
      creditAllowance: 100, currency: 'usd', status: 'paid', purchasedAt: new Date(+now - 1000),
    });
    const purchase = { ...invoice, checkoutId, workspaceId: String(workspace) };
    await queueAdsPurchase({ ...purchase, amountMinor: 0 });
    await queueAdsPurchase({ ...invoice, checkoutId: renewalCheckout, workspaceId: String(oldWorkspace) });
    await queueAdsPurchase({ ...invoice, checkoutId: revokedCheckout, workspaceId: String(revokedWorkspace) });
    const outbox = mongoose.connection.collection('platformadconversions');
    assert.equal(await outbox.countDocuments({ revoked: { $ne: true } }), 1);
    await Promise.all([queueAdsPurchase(purchase), queueAdsPurchase(purchase)]);

    const sent: Record<string, any>[] = [];
    t.mock.method(globalThis, 'fetch', async (url: URL, request: { body: string }) => {
      assert.equal(url.origin + url.pathname, 'https://www.google-analytics.com/mp/collect');
      assert.equal(url.searchParams.get('measurement_id'), 'G-EXAMPLE123');
      sent.push(JSON.parse(request.body));
      return new Response(null, { status: 204 });
    });
    t.after(startAdConversionDelivery());
    t.after(startAdConversionDelivery());
    for (let n = 0; n < 50 && await outbox.countDocuments({ sentAt: { $ne: null } }) < 2; n++) await delay(50);
    assert.deepEqual(sent.map(data => data.events[0].name).sort(), ['purchase', 'sign_up']);
    const payment = sent.find(data => data.events[0].name === 'purchase')?.events[0].params;
    assert.equal(payment.value, 25);
    assert.equal(payment.currency, 'USD');
    assert.match(payment.transaction_id, /^[a-f0-9]{32}$/);
    assert.equal(sent[0].events[0].params.session_id, sessionId);
    assert.deepEqual(sent[0].consent, { ad_user_data: 'GRANTED', ad_personalization: 'DENIED' });
  });
