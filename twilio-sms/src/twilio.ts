// Twilio's Messages API: https://www.twilio.com/docs/messaging/api/message-resource.
import { jsonObject, request, type Send } from './receiver.js';
import type { Sms } from './webhook.js';

export interface TwilioOptions {
  accountSid: string;
  /** An API key (SK…) and its secret, which can be revoked on their own, not the account's Auth Token. */
  apiKeySid: string;
  apiKeySecret: string;
  /** A Twilio number (E.164), an alphanumeric sender ID, or the SID of a Messaging Service (MG…). */
  from: string;
  /** https://api.twilio.com, or the one of another Twilio region. */
  apiUrl: string;
  fetch?: typeof fetch;
}

/** Hands an SMS to Twilio, which answers once it has queued it. */
export function twilio(options: TwilioOptions): Send<Sms> {
  const sender: Record<string, string> = /^MG[0-9a-f]{32}$/i.test(options.from) ? { MessagingServiceSid: options.from } : { From: options.from };
  return async (sms, signal) => {
    const answer = await request(options.fetch ?? fetch, `${options.apiUrl}/2010-04-01/Accounts/${options.accountSid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${options.apiKeySid}:${options.apiKeySecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: sms.to, ...sender, Body: sms.text }).toString(),
      signal,
    });
    if (!answer.ok) return answer;
    const { status, error_code: errorCode, error_message: errorMessage } = jsonObject(answer.body);
    return status === 'failed' || status === 'undelivered' || status === 'canceled'
      ? { ok: false, reason: `Twilio answered status ${status}, error ${errorCode}: ${errorMessage}` }
      : { ok: true };
  };
}
