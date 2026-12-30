// The two mail services, each one POST to its HTTP API. Both get the order not to track: SendGrid and Postmark would
// otherwise, if the account says so, send the links (which sign in and reset passwords) through their own servers.
import { jsonObject, request, type Send } from './receiver.js';
import type { Mail } from './templates.js';

/** The sender: an address, and the name shown with it. */
export interface Sender {
  email: string;
  name?: string;
}

/** The sender of `"Example" <no-reply@example.com>`, `Example <no-reply@example.com>` or `no-reply@example.com`; null for anything else. */
export function parseSender(from: string): Sender | null {
  const match = /^(?:(?:"([^"<>\r\n]*)"|([^"<>\r\n]*?))\s*<([^\s@<>",;]+@[^\s@<>",;]+)>|([^\s@<>",;]+@[^\s@<>",;]+))$/.exec(from.trim());
  if (!match) return null;
  const name = match[1] || match[2];
  return { email: (match[3] ?? match[4])!, ...(name ? { name } : {}) };
}

export interface ServiceOptions {
  from: Sender;
  fetch?: typeof fetch;
}

/** SendGrid: https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send. 202 once it took the e-mail over. */
export function sendGrid(options: ServiceOptions & { apiKey: string; apiUrl: string }): Send<Mail> {
  return async (mail, signal) => {
    const answer = await request(options.fetch ?? fetch, `${options.apiUrl}/v3/mail/send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${options.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: mail.to }] }],
        from: options.from,
        subject: mail.subject,
        // In this order: the plain text first, as in every multipart/alternative e-mail.
        content: [
          { type: 'text/plain', value: mail.text },
          { type: 'text/html', value: mail.html },
        ],
        tracking_settings: {
          click_tracking: { enable: false, enable_text: false },
          open_tracking: { enable: false },
          subscription_tracking: { enable: false },
        },
      }),
      signal,
    });
    return answer.ok ? { ok: true } : answer;
  };
}

/** Postmark: https://postmarkapp.com/developer/api/email-api. 200 with `ErrorCode` 0 once it took the e-mail over. */
export function postmark(options: ServiceOptions & { serverToken: string; messageStream: string; apiUrl?: string }): Send<Mail> {
  const from = options.from.name ? `"${options.from.name}" <${options.from.email}>` : options.from.email;
  return async (mail, signal) => {
    // Postmark's `To` is a list in one string: an address with a comma would be several, so the code would go to others.
    if (/[\s,;<>()]/.test(mail.to)) return { ok: false, reason: 'Postmark cannot be given this address: it has a character that separates addresses' };
    const answer = await request(options.fetch ?? fetch, `${options.apiUrl ?? 'https://api.postmarkapp.com'}/email`, {
      method: 'POST',
      headers: { 'X-Postmark-Server-Token': options.serverToken, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        From: from,
        To: mail.to,
        Subject: mail.subject,
        TextBody: mail.text,
        HtmlBody: mail.html,
        MessageStream: options.messageStream,
        TrackOpens: false,
        TrackLinks: 'None',
      }),
      signal,
    });
    if (!answer.ok) return answer;
    const { ErrorCode, Message } = jsonObject(answer.body);
    return ErrorCode === 0 ? { ok: true } : { ok: false, reason: `Postmark answered ErrorCode ${ErrorCode}: ${Message}` };
  };
}
