import assert from 'node:assert/strict';
import test from 'node:test';
import type Stripe from 'stripe';
import { BILLING_TIERS } from '../billing/catalog.js';
import { assertStripeObjectMode, assertStripeStartupConfiguration, validatedStripeKey } from '../billing/stripeEnvironment.js';
import { assertStripeTier } from '../billing/stripeCatalogValidation.js';

function environment(mode: 'dev' | 'prod') {
  const env: Record<string, string> = {
    BUMPAI_ENVIRONMENT: mode,
    STRIPE_SECRET_KEY: mode === 'prod' ? 'rk_live_fixture' : 'sk_test_fixture',
    STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
  };
  for (const [index, tier] of BILLING_TIERS.entries()) {
    if (tier.priceEnv) env[tier.priceEnv] = `price_fixture${index}`;
  }
  return env;
}

test('DEV accepts only test keys and PROD accepts only live keys', () => {
  for (const mode of ['dev', 'prod'] as const) {
    const env = environment(mode);
    assert.equal(validatedStripeKey(env), env.STRIPE_SECRET_KEY);
    env.STRIPE_SECRET_KEY = environment(mode === 'dev' ? 'prod' : 'dev').STRIPE_SECRET_KEY;
    assert.throws(() => validatedStripeKey(env), /requires a .* server key/);
  }
  assert.throws(() => validatedStripeKey({ STRIPE_SECRET_KEY: 'sk_live_fixture' }), /BUMPAI_ENVIRONMENT/);
});

test('PROD cannot start without complete billing; DEV can run with billing absent', () => {
  assert.doesNotThrow(() => assertStripeStartupConfiguration({ BUMPAI_ENVIRONMENT: 'dev' }));
  assert.throws(() => assertStripeStartupConfiguration({ BUMPAI_ENVIRONMENT: 'prod' }));
  const env = environment('prod');
  assert.doesNotThrow(() => assertStripeStartupConfiguration(env));
  for (const key of Object.keys(env).filter(key => key.startsWith('STRIPE_'))) {
    const incomplete = { ...env };
    delete incomplete[key];
    assert.throws(() => assertStripeStartupConfiguration(incomplete), key);
  }
  assert.throws(() => assertStripeStartupConfiguration({ ...env, STRIPE_PRICE_TEAM_BLOCK: env.STRIPE_PRICE_SOLO_BLOCK }), /duplicated/);
});

test('a validly signed webhook must still belong to the deployment mode', () => {
  for (const mode of ['dev', 'prod'] as const) {
    const env = environment(mode);
    assert.doesNotThrow(() => assertStripeObjectMode({ livemode: mode === 'prod' }, env));
    assert.throws(() => assertStripeObjectMode({ livemode: mode !== 'prod' }, env));
    assert.throws(() => assertStripeObjectMode({}, env));
  }
});

test('catalog audit rejects wrong amounts, billing intervals, and modes', () => {
  const env = environment('prod');
  const tier = BILLING_TIERS[1];
  const price = { active: true, livemode: true, currency: 'usd', unit_amount: 500, billing_scheme: 'per_unit',
    product: { id: 'prod_fixture', active: true }, recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } } as Stripe.Price;
  assert.doesNotThrow(() => assertStripeTier(tier, price, env));
  for (const change of [{ unit_amount: 800 }, { livemode: false }, { active: false }, { currency: 'eur' },
    { recurring: { ...price.recurring!, interval: 'year' as const } }]) {
    assert.throws(() => assertStripeTier(tier, { ...price, ...change }, env));
  }
});
