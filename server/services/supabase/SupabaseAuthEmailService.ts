import { Resend } from 'resend';
import { getInviteFromAddress } from '../../utils/appOrigin.js';
import { appBrand, brandOnSurface, type AppBrand } from '../AppBrand.js';
import { SupabaseError } from './policy.js';
import type { SupabaseEmailAction, SupabaseEmailRequest } from './SupabaseEmailHook.js';

/**
 * Renders and sends the confirmation, recovery and invitation email for a
 * generated app. Every message carries both the confirmation link and the
 * numeric code, so the app's link callback and its code entry both work.
 */
let client: Resend | null = null;

export function platformAppEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

/** Generated-app mail is sent by Bump, so it uses the platform sender. */
export function platformAppEmailSender(): string {
  return process.env.SUPABASE_AUTH_FROM_EMAIL?.trim() || getInviteFromAddress();
}

function resend(): Resend {
  if (!platformAppEmailConfigured()) throw new SupabaseError('Platform email delivery is not configured.', 'SUPABASE_EMAIL_HOOK_UNCONFIGURED', 503);
  client ||= new Resend(process.env.RESEND_API_KEY!.trim());
  return client;
}

const escape = (value: string) => value.replace(/[&<>"']/g, (character) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);

interface Copy { subject: string; heading: string; lead: string; action: string }

function copy(action: SupabaseEmailAction, appName: string): Copy {
  switch (action) {
    case 'invite':
      return { subject: `You have been invited to ${appName}`, heading: 'You have been invited', action: 'Accept the invitation',
        lead: `You have been invited to create an account on ${appName}.` };
    case 'recovery':
      return { subject: `Reset your ${appName} password`, heading: 'Reset your password', action: 'Reset my password',
        lead: `Use the link or the code below to choose a new password for your ${appName} account.` };
    case 'magiclink':
      return { subject: `Your ${appName} sign-in link`, heading: 'Sign in', action: 'Sign me in',
        lead: `Use the link or the code below to sign in to ${appName}.` };
    case 'email_change': case 'email_change_current': case 'email_change_new':
      return { subject: `Confirm your new email address for ${appName}`, heading: 'Confirm your new email address', action: 'Confirm this address',
        lead: `Confirm this address to finish changing the email on your ${appName} account.` };
    case 'reauthentication':
      return { subject: `Your ${appName} confirmation code`, heading: 'Confirm it is you', action: '',
        lead: `Enter the code below in ${appName} to confirm this change.` };
    default:
      return { subject: `Confirm your ${appName} account`, heading: 'Confirm your email address', action: 'Confirm my email',
        lead: `Use the link or the code below to finish creating your ${appName} account.` };
  }
}

export function renderSupabaseAuthEmail(request: SupabaseEmailRequest, link: string | null, appName: string, brandValue?: unknown) {
  const text = copy(request.action, appName);
  // The app's own primary colour, when its last build resolved one. Email
  // clients cannot read the app's stylesheet, so it is inlined here.
  const brand: AppBrand | null = appBrand(brandValue);
  const accent = brandOnSurface(brand);
  const button = link
    ? `<p style="margin:0 0 28px"><a href="${escape(link)}" style="display:inline-block;padding:12px 22px;border-radius:8px;background:${brand?.color || '#111827'};color:${brand?.onColor || '#ffffff'};font-weight:600;text-decoration:none;border:1px solid rgba(0,0,0,0.08)">${escape(text.action)}</a></p>`
    : '';
  const code = request.token
    ? `<p style="margin:0 0 8px;font-size:14px;color:#4b5563">${link ? 'Or enter this code in the app:' : 'Enter this code in the app:'}</p>
       <p style="margin:0 0 28px;font-size:30px;font-weight:700;letter-spacing:6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:${accent}">${escape(request.token)}</p>`
    : '';
  const linkFallback = link
    ? `<p style="margin:0 0 8px;font-size:13px;color:#6b7280">If the button does not work, copy this address into the browser where you started:</p>
       <p style="margin:0 0 28px;font-size:13px;word-break:break-all"><a href="${escape(link)}" style="color:#4b5563">${escape(link)}</a></p>`
    : '';
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f9fafb">
  <div style="max-width:520px;margin:0 auto;padding:40px 24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#111827">
    <p style="margin:0 0 20px;font-size:13px;font-weight:600;letter-spacing:0.4px;text-transform:uppercase;color:${accent}">${escape(appName)}</p>
    <h1 style="margin:0 0 12px;font-size:22px;font-weight:600">${escape(text.heading)}</h1>
    <p style="margin:0 0 28px;font-size:15px;line-height:1.6;color:#4b5563">${escape(text.lead)}</p>
    ${button}${code}${linkFallback}
    <p style="margin:0 0 24px;font-size:13px;line-height:1.6;color:#6b7280">This request expires shortly. If you did not make it, you can ignore this email.</p>
    <p style="margin:0;padding-top:20px;border-top:1px solid #e5e7eb;font-size:12px;color:#9ca3af">Sent for ${escape(appName)}.</p>
  </div></body></html>`;
  const plain = [
    appName, '', text.heading, '', text.lead, '',
    link ? `${text.action}: ${link}` : '',
    request.token ? `${link ? 'Or enter this code in the app' : 'Enter this code in the app'}: ${request.token}` : '',
    '', 'This request expires shortly. If you did not make it, you can ignore this email.',
  ].filter((line, index, lines) => line !== '' || lines[index - 1] !== '').join('\n');
  return { subject: text.subject, html, text: plain };
}

export async function deliverSupabaseAuthEmail(request: SupabaseEmailRequest, link: string | null, appName: string, brandValue?: unknown): Promise<void> {
  const message = renderSupabaseAuthEmail(request, link, appName, brandValue);
  const result = await resend().emails.send({
    from: platformAppEmailSender(),
    to: request.email,
    subject: message.subject,
    html: message.html,
    text: message.text,
  });
  if (result.error) throw new SupabaseError(result.error.message || 'The confirmation email could not be sent.', 'SUPABASE_EMAIL_SEND_FAILED', 502);
}
