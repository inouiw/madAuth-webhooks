import type { IncomingMessage, ServerResponse } from 'node:http';
import { verifyWebhook, type WebhookKeys } from '@madauth/server/webhook';

/** How calls are checked: `v1a` with madAuth's published keys, `v1` with the shared secret, or either. */
export interface ReceiverOptions {
  /** madAuth's public keys, from `webhookKeys(WEBHOOK_KEYS_URL)`: a call with a valid `v1a` signature is accepted. */
  keys?: WebhookKeys;
  /** The same WEBHOOK_SECRET madAuth uses: a call with a valid `v1` signature is accepted. */
  secret?: string;
  /** If set, only these e-mail domains may sign up (answers user.signing_up, signup.before before madAuth 0.5). */
  allowedDomains?: string[];
  /** Where to print; the terminal by default. */
  log?: (line: string) => void;
}

interface Call {
  type: string;
  data: Record<string, any>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (body += chunk));
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

/** The names madAuth used before 0.5 for the calls this receiver answers, and their names now: both work. */
const LEGACY_TYPES: Record<string, string> = {
  'email.verify': 'email.send_verification',
  'email.reset': 'email.send_password_reset',
  'email.signin': 'email.send_signin_link',
  'email.already_registered': 'email.send_already_registered',
  'email.no_password': 'email.send_password_reset_no_password',
  'sms.code': 'sms.send_code',
  'signup.before': 'user.signing_up',
};

/** The parsed call, or null if the body is not a JSON object with a string `type` and an object `data`. */
function parseCall(body: string): Call | null {
  try {
    const call = JSON.parse(body) as Call | null;
    if (!call || typeof call.type !== 'string' || !call.data || typeof call.data !== 'object') return null;
    return { ...call, type: LEGACY_TYPES[call.type] ?? call.type };
  } catch {
    return null;
  }
}

/** A 6-digit code as it is shown: `513 416`. */
const spaced = (code: unknown) => `${String(code ?? '').slice(0, 3)} ${String(code ?? '').slice(3)}`;

/** Handles madAuth's webhook calls: prints e-mails, SMS and events, and answers the sign-up check. */
export function createReceiver(options: ReceiverOptions) {
  const log = options.log ?? ((line: string) => console.log(line));

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const reply = (status: number, body?: unknown) => {
      res.writeHead(status, body === undefined ? {} : { 'Content-Type': 'application/json' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (req.method !== 'POST') return reply(405);

    // Verify the raw body exactly as it arrived: re-serialized JSON would not match the signature.
    let body: string;
    try {
      body = await readBody(req);
    } catch {
      return; // The client went away mid-request; there is no one to answer.
    }
    if (!(await verifyWebhook({ keys: options.keys, secret: options.secret }, req.headers, body))) {
      const why = [
        options.keys && 'is WEBHOOK_KEYS_URL the /.well-known/webhook-keys.json of this madAuth server, and does it list a key?',
        options.secret && 'do madAuth and this receiver use the same WEBHOOK_SECRET?',
      ].filter(Boolean);
      log(`[webhook] Rejected a call with a wrong signature: ${why.join(' Or ')}`);
      return reply(401);
    }
    const call = parseCall(body);
    if (!call) {
      log('[webhook] Rejected a call whose body is not {"type": ..., "data": {...}}.');
      return reply(400);
    }
    const { type, data } = call;

    if (type === 'email.send_verification' || type === 'email.send_password_reset' || type === 'email.send_signin_link' || type === 'email.send_email_change') {
      const what =
        type === 'email.send_verification'
          ? 'Confirm your e-mail address'
          : type === 'email.send_password_reset'
            ? 'Reset your password'
            : type === 'email.send_email_change'
              ? 'Confirm your new e-mail address'
              : 'Sign in';
      log(`\n[webhook] E-mail to ${data.to}: ${what} (${data.site})`);
      log(`  Link: ${data.link}`);
      log(`  Code: ${spaced(data.code)}\n`);
      return reply(200);
    }
    if (type === 'sms.send_code') {
      // What the code is for: confirming a new number, the second step of a sign-in, or approving a change to the number.
      const what = data.purpose === 'setup' ? 'Confirm your phone number' : data.purpose === 'approve' ? 'Change your phone number' : 'Sign in';
      log(`\n[webhook] SMS to ${data.to}: ${what} (${data.site})`);
      log(`  Code: ${spaced(data.code)}\n`);
      return reply(200);
    }
    if (type === 'email.send_already_registered' || type === 'email.send_password_reset_no_password') {
      const what = type === 'email.send_password_reset_no_password' ? 'You have no password to reset' : 'You already have an account';
      const methods = Array.isArray(data.methods) ? data.methods.map(String).join(', ') : '';
      log(`\n[webhook] E-mail to ${data.to}: ${what} (${data.site})${methods ? `, signs in with: ${methods}` : ''}`);
      log(`  Sign in: ${data.link}\n`);
      return reply(200);
    }
    if (type === 'email.send_sign_in_hint') {
      const methods = Array.isArray(data.methods) ? data.methods.map(String).join(', ') : '';
      log(`\n[webhook] E-mail to ${data.to}: How you sign in (${data.site})${methods ? `, signs in with: ${methods}` : ''}`);
      log(`  Sign in: ${data.link}\n`);
      return reply(200);
    }
    if (type === 'email.send_no_account') {
      // To an address nobody signs in with, perhaps a stranger's: the call names no user.
      log(`\n[webhook] E-mail to ${data.to}: There is no account for this address (${data.site})`);
      log(`  Sign in: ${data.link}\n`);
      return reply(200);
    }
    if (type === 'email.send_email_changed') {
      // To the former address, which the notice doesn't tell the new one.
      log(`\n[webhook] E-mail to ${data.to}: Your e-mail address was changed (${data.site})`);
      log(`  Not you? ${data.link}\n`);
      return reply(200);
    }
    if (type === 'email.send_impersonated') {
      log(`\n[webhook] E-mail to ${data.to}: Someone is using the app as you (${data.site})`);
      if (data.reason) log(`  Reason: ${data.reason}`);
      log(`  Ends: ${new Date(data.expiresAt).toLocaleString()} at the latest\n`);
      return reply(200);
    }
    if (type === 'user.signing_up') {
      const domain = String(data.email).split('@').pop()!.toLowerCase();
      const allowed = !options.allowedDomains?.length || options.allowedDomains.includes(domain);
      log(`[webhook] Sign-up check for ${data.email} (${data.method ?? 'password'}): ${allowed ? 'allowed' : 'refused'}`);
      return reply(200, allowed ? { allow: true } : { allow: false, message: `Only addresses at ${options.allowedDomains!.join(', ')} can sign up.` });
    }
    if (type === 'user.claims_changed') {
      // madAuth 0.5 sends the user; before, their address as `email`.
      log(`[webhook] user.claims_changed: ${data.user?.email ?? data.email} now has ${JSON.stringify(data.claims ?? {})} (set by ${data.by})`);
      return reply(204);
    }
    // What else the event says: how they signed in (`password`), and the other fields as `phone: +41…`, `by: admin@…`.
    const details = [
      ...Object.entries(data)
        .filter(([key, value]) => key !== 'user' && value != null && typeof value !== 'object')
        .map(([key, value]) => (key === 'method' || key === 'via' ? String(value) : `${key}: ${value}`)),
      ...sessionDetails(data.session),
      // The other objects madAuth names by their id and name, e.g. `byApiKey: CI (key_1)`, `passkey: Laptop (acc_1)`.
      ...Object.entries(data)
        .filter(([key, value]) => key !== 'user' && key !== 'session' && isNamed(value))
        .map(([key, value]) => `${key}: ${(value as { name: string; id: string }).name} (${(value as { id: string }).id})`),
    ];
    log(`[webhook] ${type}: ${data.user?.email ?? data.user?.id ?? ''}${details.length ? ` (${details.join(', ')})` : ''}`);
    return reply(204);
  };
}

/**
 * The session of `user.signed_in` (its id and device, madAuth 0.7.5) and `user.session_ended` (its id), e.g.
 * `session: ses_…, from Firefox on macOS, 203.0.113.7`.
 */
function sessionDetails(session: unknown): string[] {
  if (!session || typeof session !== 'object') return [];
  const { id, browser, os, ip } = session as { id?: unknown; browser?: unknown; os?: unknown; ip?: unknown };
  const device = [browser, os].filter((part) => typeof part === 'string' && part).join(' on ');
  const hasDevice = 'browser' in session || 'os' in session || 'ip' in session;
  return [
    ...(typeof id === 'string' ? [`session: ${id}`] : []),
    ...(hasDevice ? [`from ${device || 'an unknown device'}${typeof ip === 'string' && ip ? `, ${ip}` : ''}`] : []),
  ];
}

/** An object with a string `id` and `name`, as madAuth sends an API key, a passkey or the API key of an admin. */
function isNamed(value: unknown): boolean {
  return !!value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string' && typeof (value as { name?: unknown }).name === 'string';
}
