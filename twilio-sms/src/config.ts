// The settings, from the environment (see README.md).
import { forwardTo } from './forward.js';
import { apiUrlFromEnv, createReceiver, setting, signatureFromEnv, type Env, type Receiver } from './receiver.js';
import { twilio } from './twilio.js';
import { isSecureUrl } from './webhook.js';

/** The receiver the environment describes, or what is wrong with it. */
export function receiverFromEnv(env: Env, fetchImpl?: typeof fetch): { receiver: Receiver; sends: string } | { problem: string } {
  const signature = signatureFromEnv(env);
  if ('problem' in signature) return signature;

  const accountSid = setting(env, 'TWILIO_ACCOUNT_SID') ?? '';
  const apiKeySid = setting(env, 'TWILIO_API_KEY_SID') ?? '';
  const apiKeySecret = setting(env, 'TWILIO_API_KEY_SECRET');
  const from = setting(env, 'TWILIO_FROM');
  if (!/^AC[0-9a-f]{32}$/i.test(accountSid)) return { problem: 'Set TWILIO_ACCOUNT_SID to the SID of your Twilio account: AC and 32 characters.' };
  if (!/^SK[0-9a-f]{32}$/i.test(apiKeySid) || !apiKeySecret) return { problem: 'Set TWILIO_API_KEY_SID (SK and 32 characters) and TWILIO_API_KEY_SECRET to an API key of your Twilio account.' };
  if (!from) return { problem: 'Set TWILIO_FROM to your Twilio number (e.g. +15551234567), a sender ID, or the SID of a Messaging Service (MG…).' };
  const api = apiUrlFromEnv(env, 'TWILIO_API_URL', 'https://api.twilio.com');
  if ('problem' in api) return api;
  const others = setting(env, 'OTHER_CALLS_URL');
  if (others && !isSecureUrl(others)) return { problem: `OTHER_CALLS_URL must be https (http only on this machine): the calls carry sign-in links and codes. It is "${others}".` };

  return {
    sends: `sends SMS codes with Twilio, ${others ? `passes the other calls on to ${new URL(others).host}` : 'and nothing else (no OTHER_CALLS_URL)'}`,
    receiver: createReceiver({
      ...signature,
      sendSms: twilio({ accountSid, apiKeySid, apiKeySecret, from, apiUrl: api.url, fetch: fetchImpl }),
      sendMail: { missing: "An e-mail arrived, but this receiver sends SMS only: set OTHER_CALLS_URL to a receiver that sends e-mails, or take the e-mails out of the madAuth server's WEBHOOK_EVENTS." },
      others: others ? forwardTo(others, fetchImpl) : undefined,
      fetch: fetchImpl,
    }),
  };
}
