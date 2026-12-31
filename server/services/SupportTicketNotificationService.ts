import { Resend } from "resend";
import type { ISupportTicket } from "../models/SupportTicket.mongoose.js";

let resend: Resend | null = null;

function client(): Resend | null {
  if (!process.env.RESEND_API_KEY) return null;
  if (!resend) resend = new Resend(process.env.RESEND_API_KEY);
  return resend;
}

/**
 * Optional operational notification. Persistence never depends on email:
 * missing configuration or provider failures are logged without losing tickets.
 */
export async function notifySupportTicketCreated(ticket: ISupportTicket): Promise<void> {
  const recipient = process.env.SUPPORT_NOTIFICATION_EMAIL;
  const from = process.env.SUPPORT_FROM_EMAIL;
  const resendClient = client();
  if (!recipient || !from || !resendClient) return;

  const result = await resendClient.emails.send(
    {
      from,
      to: [recipient],
      subject: `[${ticket.ticketNumber}] ${ticket.subject}`,
      text: [
        `Ticket: ${ticket.ticketNumber}`,
        `User: ${ticket.userEmail || ticket.userId}`,
        `Category: ${ticket.category}`,
        `Priority: ${ticket.priority}`,
        ticket.appLink ? `App: ${ticket.appLink}` : "",
        "",
        ticket.description,
      ].filter(Boolean).join("\n"),
    },
    { idempotencyKey: `support-ticket/${String(ticket._id)}` },
  );

  if (result.error) {
    throw new Error(`Resend rejected the support notification: ${result.error.message}`);
  }
}
