// Handles madAuth's webhook calls whatever the platform and the service: checks the signature, makes the message, hands
// it to `sendMail` or `sendSms`, and answers 200 only once that service accepted it. The receivers of madAuth-webhooks
// share this file as identical copies (scripts/sync-shared.mjs there); in a copy of your own, change it as you like.
import type { Mail } from './templates.js';
import { checkSignature, isSecureUrl, messageOf, parseCall, signatureGate, signatureProblem, type Sms } from './webhook.js';

/** Whether the service accepted a message; `reason` goes to the log. */
export type SendResult = { ok: true } | { ok: false; reason: string };

/** Hands a message to a service. `signal` ends the attempt in time to still answer madAuth. */
export type Send<Message> = (message: Message, signal: AbortSignal) => Promise<SendResult>;

/** A webhook call as it arrived: the raw body, since the signature is over exactly that. */
export interface RawCall {
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface Reply {
  status: number;
  /** JSON. */
  body?: string;
}

export interface ReceiverOptions {
  webhookKeysUrl?: string;
  secret?: string;
  /** Sends the e-mails, or why this receiver doesn't: that is logged and answered with 400, so madAuth reports it. */
  sendMail: Send<Mail> | { missing: string };
  /** Sends the SMS codes, or why this receiver doesn't. */
  sendSms: Send<Sms> | { missing: string };
  /** Answers every call but the SMS codes instead of this receiver, e.g. by passing it on. */
  others?: (call: RawCall, signal: AbortSignal) => Promise<Reply>;
  /** Fetches madAuth's keys; the global fetch by default. */
  fetch?: typeof fetch;
}

export type Log = Pick<Console, 'error' | 'warn'>;

/** madAuth waits 10 seconds for an answer: by then it must know that a message did not go out. */
const TIME_LIMIT_MS = 8_000;

export function createReceiver(options: ReceiverOptions) {
  const gate = signatureGate(options);

  return async (raw: RawCall, log: Log = console): Promise<Reply> => {
    const signal = AbortSignal.timeout(TIME_LIMIT_MS);
    const check = await checkSignature(gate, raw.headers, raw.body);
    if (!check.ok) {
      (check.status >= 500 ? log.error : log.warn)(check.log);
      return { status: check.status };
    }
    const call = parseCall(raw.body);
    if (!call) return { status: 400 };
    if (options.others && call.type !== 'sms.send_code') return options.others(raw, signal);

    const refuse = (why: string): Reply => {
      log.error(why);
      return { status: 400 };
    };
    // The texts need both, but for the notice of an impersonation, which has no link; a message without them must not count as sent.
    if (call.type.startsWith('email.send_') && !(isText(call.data.to) && (isText(call.data.link) || call.type === 'email.send_impersonated'))) {
      return refuse(`"${call.type}" arrived without an address or a link: is the madAuth server newer than this receiver?`);
    }
    const message = messageOf(call);
    // The sign-up check and events are not this receiver's business: an empty 2xx allows them.
    if (message.kind === 'none') return { status: 204 };
    if (message.kind === 'unsendable') return refuse(message.log);

    const deliver = async <Message>(send: Send<Message> | { missing: string }, content: Message, to: string): Promise<Reply> => {
      if ('missing' in send) return refuse(send.missing);
      const sent = await send(content, signal);
      if (sent.ok) return { status: 200 };
      // Not 2xx: madAuth then tells the user that it can't be sent right now.
      log.error(`"${call.type}" to ${to} was not sent: ${sent.reason}`);
      return { status: 502 };
    };
    return message.kind === 'sms' ? deliver(options.sendSms, message.sms, message.sms.to) : deliver(options.sendMail, message.mail, message.mail.to);
  };
}

export type Receiver = ReturnType<typeof createReceiver>;

const isText = (value: unknown): boolean => typeof value === 'string' && value !== '';

/**
 * A request to a service's HTTP API: the body of a 2xx answer, or why there is none. It follows no redirect, which
 * would take the credentials and the message's code to another place.
 */
export async function request(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<{ ok: true; body: string } | { ok: false; reason: string }> {
  const answer = await fetchImpl(url, { ...init, redirect: 'error' }).then(
    async (response) => ({ response, body: await response.text() }),
    (e: Error) => e,
  ).catch((e: Error) => e);
  if (answer instanceof Error) {
    const cause = answer.cause instanceof Error ? ` (${answer.cause.message})` : '';
    return { ok: false, reason: answer.name === 'TimeoutError' ? `${new URL(url).host} did not answer in time` : `${new URL(url).host}: ${answer.message}${cause}` };
  }
  const { response, body } = answer;
  return response.ok ? { ok: true, body } : { ok: false, reason: `${new URL(url).host} answered HTTP ${response.status}: ${body.slice(0, 500)}` };
}

/** The JSON object in `body`, or an empty one. */
export function jsonObject(body: string): Record<string, unknown> {
  try {
    const value = JSON.parse(body) as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export type Env = Record<string, string | undefined>;

/** A setting without surrounding spaces; undefined when it is not set or empty. */
export const setting = (env: Env, name: string): string | undefined => env[name]?.trim() || undefined;

/** How calls are checked, from WEBHOOK_KEYS_URL and WEBHOOK_SECRET (either or both), or what is wrong with them. */
export function signatureFromEnv(env: Env): { webhookKeysUrl?: string; secret?: string } | { problem: string } {
  const signature = { webhookKeysUrl: setting(env, 'WEBHOOK_KEYS_URL'), secret: setting(env, 'WEBHOOK_SECRET') };
  const problem = signatureProblem(signature);
  return problem ? { problem } : signature;
}

/** The base URL of a service's API from the setting `name`, without a slash at the end; https, or http on this machine. */
export function apiUrlFromEnv(env: Env, name: string, fallback?: string): { url: string } | { problem: string } {
  const url = setting(env, name) ?? fallback;
  if (!url) return { problem: `Set ${name}.` };
  return isSecureUrl(url) ? { url: url.replace(/\/+$/, '') } : { problem: `${name} must be an https URL, but is "${url}".` };
}
