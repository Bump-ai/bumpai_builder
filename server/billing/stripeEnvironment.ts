import { STRIPE_UNIT_TIERS } from './catalog.js';

type BillingEnvironment = Record<string, string | undefined>;

function configurationError(message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status: 503 });
}

export function expectedStripeLivemode(env: BillingEnvironment = process.env): boolean {
  const environment = env.BUMPAI_ENVIRONMENT?.trim().toLowerCase();
  if (environment !== 'dev' && environment !== 'prod') {
    throw configurationError('Stripe requires BUMPAI_ENVIRONMENT to be dev or prod.');
  }
  return environment === 'prod';
}

export function validatedStripeKey(env: BillingEnvironment = process.env): string {
  const live = expectedStripeLivemode(env);
  const key = env.STRIPE_SECRET_KEY ?? '';
  const pattern = live ? /^(?:sk|rk)_live_[A-Za-z0-9]+$/ : /^(?:sk|rk)_test_[A-Za-z0-9]+$/;
  if (!pattern.test(key)) {
    throw configurationError(`Stripe requires a ${live ? 'live' : 'test'} server key in this environment.`);
  }
  return key;
}

export function assertStripeObjectMode(
  object: { livemode?: boolean },
  env: BillingEnvironment = process.env,
): void {
  if (object.livemode !== expectedStripeLivemode(env)) {
    throw configurationError('Stripe object mode does not match the deployment environment.');
  }
}

// Production must never become ready with optional, incomplete, or test billing.
// DEV may still run without billing while its isolated test catalog is prepared.
export function assertStripeStartupConfiguration(env: BillingEnvironment = process.env): void {
  if (env.BUMPAI_ENVIRONMENT?.trim().toLowerCase() !== 'prod' && !env.STRIPE_SECRET_KEY) return;
  validatedStripeKey(env);
  if (!/^whsec_[A-Za-z0-9]+$/.test(env.STRIPE_WEBHOOK_SECRET ?? '')) {
    throw configurationError('Stripe webhook signing secret is missing or invalid.');
  }
  const priceIds = new Set<string>();
  for (const tier of STRIPE_UNIT_TIERS) {
    if (!tier.priceEnv) continue;
    const priceId = env[tier.priceEnv] ?? '';
    if (!/^price_[A-Za-z0-9]+$/.test(priceId) || priceIds.has(priceId)) {
      throw configurationError(`Stripe price is missing, invalid, or duplicated: ${tier.priceEnv}.`);
    }
    priceIds.add(priceId);
  }
}
