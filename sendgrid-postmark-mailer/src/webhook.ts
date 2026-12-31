// What a receiver does with a madAuth call before it sends anything: check the signature, parse the call, and make
// the e-mail or SMS it asks for. The receivers of madAuth-webhooks share this file and templates.ts as identical
// copies (scripts/sync-shared.mjs there); in a copy of your own, change them as you like.
import { verifyWebhook, webhookKeys, type WebhookKeys } from '@madauth/server/webhook';
import { alreadyRegisteredMail, emailChangeMail, emailChangedMail, impersonatedMail, noAccountMail, noPasswordMail, resetPasswordMail, signInHintMail, signInMail, smsText, type Mail, verifyEmailMail } from './templates.js';

/** How the signatures are checked, made once at the start; with a `problem`, every call is refused with 500. */
export type SignatureGate = { keys?: WebhookKeys; secret?: string } | { problem: string };

export interface SignatureOptions {
  /** madAuth's `<MADAUTH_ISSUER>/.well-known/webhook-keys.json`, whose public keys check the `v1a` signatures. */
  webhookKeysUrl?: string;
  /** The same WEBHOOK_SECRET madAuth uses, for `v1`. With both, either signature is accepted. */
  secret?: string;
  /** Fetches madAuth's keys; the global fetch by default. */
  fetch?: typeof fetch;
}

/** Hosts that may be called over plain http: this machine, also from a container on it. */
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', 'host.docker.internal'];

/** Whether `url` is https, or http on this machine. */
export function isSecureUrl(url: string): boolean {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  return !!parsed && (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && LOCAL_HOSTS.includes(parsed.hostname)));
}

/** What is wrong with the settings that check the signatures; undefined if nothing is. */
export function signatureProblem({ webhookKeysUrl, secret }: SignatureOptions): string | undefined {
  if (!webhookKeysUrl && !secret) return 'Set WEBHOOK_KEYS_URL (madAuth 0.7.5 or newer) or WEBHOOK_SECRET: nothing checks the calls.';
  // The keys decide which calls are madAuth's (and webhookKeys throws for such a URL).
  if (webhookKeysUrl && !isSecureUrl(webhookKeysUrl)) {
    return `WEBHOOK_KEYS_URL must be https (http only on this machine), e.g. https://example.com/.well-known/webhook-keys.json, but is "${webhookKeysUrl}".`;
  }
  // verifyWebhook rejects a malformed secret silently, which would look like a wrong signature on every call.
  if (secret && !secret.startsWith('whsec_')) return 'WEBHOOK_SECRET must start with "whsec_": copy it exactly as the madAuth server has it.';
  return undefined;
}

export function signatureGate(options: SignatureOptions): SignatureGate {
  const problem = signatureProblem(options);
  if (problem) return { problem };
  const { webhookKeysUrl, secret } = options;
  const keys = webhookKeysUrl ? webhookKeys(webhookKeysUrl, { fetch: options.fetch }) : undefined;
  // Fetched now, while the receiver starts, so the first call doesn't wait for it; a failure is logged and retried at the call.
  void keys?.keys();
  return { keys, secret };
}

type Headers = Parameters<typeof verifyWebhook>[1];

/** Whether a call is signed by madAuth, checked on the raw body; if not, the answer and what the log says. */
export async function checkSignature(gate: SignatureGate, headers: Headers, body: string): Promise<{ ok: true } | { ok: false; status: 401 | 500 | 503; log: string }> {
  if ('problem' in gate) return { ok: false, status: 500, log: gate.problem };
  if (await verifyWebhook(gate, headers, body)) return { ok: true };
  // Without any of madAuth's keys (their fetch failed: logged above), the call may be madAuth's all the same: not 401,
  // so madAuth's log doesn't take it for a wrong signature.
  if (gate.keys && !(await gate.keys.keys()).length) {
    return { ok: false, status: 503, log: "Rejected a call: madAuth's webhook keys could not be fetched from WEBHOOK_KEYS_URL (see the error above), so no v1a signature can be checked." };
  }
  const why = [
    gate.keys && 'is WEBHOOK_KEYS_URL the /.well-known/webhook-keys.json of this madAuth server, and does it list a key?',
    gate.secret && 'do madAuth and this function use the same WEBHOOK_SECRET?',
  ].filter(Boolean);
  return { ok: false, status: 401, log: `Rejected a call with a wrong signature: ${why.join(' Or ')}` };
}

export interface Call {
  type: string;
  data: Record<string, any>;
}

/**
 * The names madAuth used before 0.5, and their names now. Both work, so a receiver can be deployed before
 * a madAuth server is upgraded, and still sends the e-mails of one that isn't yet.
 */
const LEGACY_TYPES: Record<string, string> = {
  'email.verify': 'email.send_verification',
  'email.reset': 'email.send_password_reset',
  'email.signin': 'email.send_signin_link',
  'email.already_registered': 'email.send_already_registered',
  'email.no_password': 'email.send_password_reset_no_password',
  'sms.code': 'sms.send_code',
};

/** The parsed call, under its name of today, or null if the body is not a JSON object with a string `type` and an object `data`. */
export function parseCall(body: string): Call | null {
  try {
    const call = JSON.parse(body) as Call | null;
    if (!call || typeof call.type !== 'string' || !call.data || typeof call.data !== 'object') return null;
    return { ...call, type: LEGACY_TYPES[call.type] ?? call.type };
  } catch {
    return null;
  }
}

/** How the user signs in, from the call's `methods` (e.g. `["google"]`); empty when the call has none. */
const methodsOf = (data: Record<string, any>): string[] => (Array.isArray(data.methods) ? data.methods.map(String) : []);

/** The e-mail for a webhook call, or null if the call is not an e-mail. */
function mailFor({ type, data }: Call): Mail | null {
  switch (type) {
    case 'email.send_verification':
      return verifyEmailMail(data.to, data.site, data.link, data.code);
    case 'email.send_password_reset':
      return resetPasswordMail(data.to, data.site, data.link, data.code);
    case 'email.send_signin_link':
      return signInMail(data.to, data.site, data.link, data.code);
    case 'email.send_already_registered':
      return alreadyRegisteredMail(data.to, data.site, data.link, methodsOf(data));
    case 'email.send_password_reset_no_password':
      return noPasswordMail(data.to, data.site, data.link, methodsOf(data));
    case 'email.send_sign_in_hint':
      return signInHintMail(data.to, data.site, data.link, methodsOf(data));
    case 'email.send_no_account':
      return noAccountMail(data.to, data.site, data.link);
    case 'email.send_email_change':
      return emailChangeMail(data.to, data.site, data.link, data.code);
    case 'email.send_email_changed':
      return emailChangedMail(data.to, data.site, data.link);
    case 'email.send_impersonated':
      return impersonatedMail(data.to, data.site, data);
    default:
      return null;
  }
}

/**
 * Whether a call is a message to send (an e-mail or an SMS, which carry `to`) rather than an event (madAuth before
 * 0.5 named some `email.verified`, `sms.enabled`, …; they carry `user`): only a message that can't be sent is an error.
 */
const isMessage = ({ type, data }: Call): boolean => (type.startsWith('email.') || type.startsWith('sms.')) && typeof data.to === 'string';

export interface Sms {
  /** The number, E.164. */
  to: string;
  text: string;
}

/**
 * What a call asks to send: an e-mail, an SMS, or `none` (the sign-up check, an event). `unsendable` is a message this
 * version can't send: answer not 2xx, so madAuth doesn't count it as sent but tells the user that it can't be sent
 * right now, and `log` says what to do.
 */
export function messageOf(call: Call): { kind: 'mail'; mail: Mail } | { kind: 'sms'; sms: Sms } | { kind: 'none' } | { kind: 'unsendable'; log: string } {
  if (call.type === 'sms.send_code') {
    const to = String(call.data.to ?? '');
    const code = String(call.data.code ?? '');
    // An SMS service would send an empty code.
    if (!to || !code) return { kind: 'unsendable', log: `An SMS code arrived without ${to ? 'a code' : 'a number'}: is the madAuth server newer than this function?` };
    return { kind: 'sms', sms: { to, text: smsText(String(call.data.site ?? ''), code, call.data.purpose) } };
  }
  const mail = mailFor(call);
  if (mail) return { kind: 'mail', mail };
  if (!isMessage(call)) return { kind: 'none' };
  return { kind: 'unsendable', log: `Unknown e-mail or SMS type "${call.type}": update this function, or take the type out of the madAuth server's WEBHOOK_EVENTS.` };
}
