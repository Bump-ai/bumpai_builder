import { Profile, type IProfile } from '../models/Profile.mongoose.js';
import { getAppOrigin, getInviteFromAddress } from '../utils/appOrigin.js';
import { escapeHtml } from './app-auth/policy.js';

const retryDelayMs = 5 * 60_000;
// Resend retains an idempotency key for 24 hours. Stop before that window ends.
const retryWindowMs = 23 * 60 * 60_000;

export function welcomeEmailEnabled() {
  return process.env.BUMPAI_ENVIRONMENT === 'prod';
}

export async function queueWelcomeEmail(
  profile: IProfile,
  identity: { email: string; verified: boolean },
) {
  if (!welcomeEmailEnabled() || !profile.welcomeEmail?.eligible || profile.welcomeEmail.queuedAt ||
      !identity.verified || !identity.email || identity.email.endsWith('@placeholder.email') ||
      profile.email !== identity.email) return;

  const now = new Date();
  try {
    await Profile.updateOne({
      _id: profile._id,
      email: identity.email,
      deletedAt: null,
      'welcomeEmail.eligible': true,
      'welcomeEmail.queuedAt': { $exists: false },
    }, {
      $set: { 'welcomeEmail.queuedAt': now, 'welcomeEmail.nextAttemptAt': now },
    });
  } catch {
    console.warn('[WelcomeEmail] Could not queue onboarding email. Profile sync can retry.');
  }
}

export function buildWelcomeEmail(origin: string) {
  const dashboard = new URL('/dashboard', origin).href;
  const quickStart = new URL('/docs/quick-start', origin).href;
  const subject = 'Welcome to Bump AI';
  const announcement = 'Your Bump AI account is ready.';
  const instructions = 'Open your dashboard and describe what you want to build. Builder will create a first version you can preview and refine.';
  const help = 'Questions? Reply to this email and we’ll help.';

  return {
    subject,
    reply_to: process.env.SUPPORT_REPLY_TO || 'support@builder.example.com',
    text: `${announcement}\n\n${instructions}\n\nStart building: ${dashboard}\nQuick-start guide: ${quickStart}\n\n${help}\n\nThe Bump AI team`,
    html: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>${subject}</title></head><body style="font:16px/1.6 system-ui,sans-serif;margin:24px;color:#172133"><main style="max-width:560px;margin:auto"><h1 style="font-size:24px">${subject}</h1><p>${announcement}</p><p>${instructions}</p><p><a href="${escapeHtml(dashboard)}" style="display:inline-block;padding:12px 18px;background:#222059;color:white;border-radius:6px">Start building</a></p><p><a href="${escapeHtml(quickStart)}">Read the quick-start guide</a></p><p>${help}</p><p>The Bump AI team</p></main></body></html>`,
  };
}

export async function deliverNextWelcomeEmail(key: string, now = new Date()) {
  const nextAttemptAt = new Date(now.getTime() + retryDelayMs);
  // This claim is atomic across Main replicas. After a restart, the same
  // provider key lets another replica retry without sending a duplicate.
  const profile = await Profile.findOneAndUpdate({
    'welcomeEmail.nextAttemptAt': { $lte: now },
  }, {
    $set: { 'welcomeEmail.nextAttemptAt': nextAttemptAt },
  }, {
    sort: { 'welcomeEmail.nextAttemptAt': 1 },
    returnDocument: 'after',
  }).select('email deletedAt welcomeEmail.queuedAt').lean();
  if (!profile) return false;

  const queuedAt = profile.welcomeEmail?.queuedAt;
  if (queuedAt && now.getTime() - queuedAt.getTime() < retryWindowMs && !profile.deletedAt) {
    if (await sendWelcomeEmail(key, profile.email, String(profile._id)) === 'retry') return false;
  }
  await Profile.updateOne({ _id: profile._id, 'welcomeEmail.nextAttemptAt': nextAttemptAt },
    { $unset: { welcomeEmail: 1 } });
  return true;
}

async function sendWelcomeEmail(key: string, recipient: string, profileId: string) {
  let response: Response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `platform-welcome/${profileId}`,
      },
      body: JSON.stringify({
        ...buildWelcomeEmail(getAppOrigin()),
        from: getInviteFromAddress(),
        to: [recipient],
      }),
      signal: AbortSignal.timeout(8_000),
      redirect: 'error',
    });
  } catch {
    console.warn('[WelcomeEmail] Sending request failed. Will retry.');
    return 'retry';
  }

  if (response.ok) {
    await response.body?.cancel().catch(() => {});
    return 'complete';
  }
  const error = response.status === 409 ? await response.json().catch(() => null) : undefined;
  if (response.status !== 409) await response.body?.cancel().catch(() => {});
  const retry = response.status === 408 || response.status === 429 || response.status >= 500 ||
    error?.name === 'concurrent_idempotent_requests';
  console.warn(`[WelcomeEmail] Provider returned HTTP ${response.status}.${retry ? ' Will retry.' : ''}`);
  return retry ? 'retry' : 'complete';
}

export function startWelcomeEmailDelivery() {
  const key = process.env.RESEND_API_KEY?.trim();
  if (!welcomeEmailEnabled() || !key) return () => {};
  let running = false;
  let stopped = false;
  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try {
      for (let count = 0; count < 10 && !stopped; count += 1) {
        if (!await deliverNextWelcomeEmail(key)) break;
      }
    } catch {
      console.warn('[WelcomeEmail] Delivery worker will retry.');
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 15_000);
  timer.unref();
  return () => { stopped = true; clearInterval(timer); };
}
