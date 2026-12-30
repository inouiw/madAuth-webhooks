// The settings, from the environment (see README.md).
import { apiUrlFromEnv, createReceiver, setting, signatureFromEnv, type Env, type Receiver } from './receiver.js';
import { parseSender, postmark, sendGrid } from './services.js';

/** The receiver the environment describes, or what is wrong with it. */
export function receiverFromEnv(env: Env, fetchImpl?: typeof fetch): { receiver: Receiver; sends: string } | { problem: string } {
  const signature = signatureFromEnv(env);
  if ('problem' in signature) return signature;

  const apiKey = setting(env, 'SENDGRID_API_KEY');
  const serverToken = setting(env, 'POSTMARK_SERVER_TOKEN');
  if (apiKey && serverToken) return { problem: 'Both SENDGRID_API_KEY and POSTMARK_SERVER_TOKEN are set: remove the one of the service that should not send.' };
  if (!apiKey && !serverToken) return { problem: 'Set SENDGRID_API_KEY or POSTMARK_SERVER_TOKEN.' };

  const from = parseSender(setting(env, 'MAIL_FROM') ?? '');
  if (!from) return { problem: 'Set MAIL_FROM to the sender, e.g. "Example" <no-reply@example.com>.' };
  const api = apiUrlFromEnv(env, 'SENDGRID_API_URL', 'https://api.sendgrid.com');
  if ('problem' in api) return api;

  const sendMail = apiKey
    ? sendGrid({ apiKey, apiUrl: api.url, from, fetch: fetchImpl })
    : postmark({ serverToken: serverToken!, messageStream: setting(env, 'POSTMARK_MESSAGE_STREAM') ?? 'outbound', from, fetch: fetchImpl });
  return {
    sends: `sends e-mails from ${from.email} with ${apiKey ? 'SendGrid' : 'Postmark'}`,
    receiver: createReceiver({
      ...signature,
      sendMail,
      sendSms: { missing: "An SMS code arrived, but this receiver sends e-mails only: put twilio-sms in front of it, or take sms.send_code out of the madAuth server's WEBHOOK_EVENTS." },
      fetch: fetchImpl,
    }),
  };
}
