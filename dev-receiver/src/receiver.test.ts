import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { generateWebhookSecret, signWebhook, webhookKeys } from '@madauth/server/webhook';
import { createReceiver, type ReceiverOptions } from './receiver.js';

const secret = generateWebhookSecret();
// madAuth's webhook key (v1a), and the list it publishes at /.well-known/webhook-keys.json.
const webhookKey = generateKeyPairSync('ed25519');
const KEYS_URL = 'http://localhost:8787/.well-known/webhook-keys.json';
const published = { keys: [{ ...webhookKey.publicKey.export({ format: 'jwk' }), alg: 'Ed25519', use: 'sig', kid: 'k1' }] };
const keys = webhookKeys(KEYS_URL, { fetch: (async () => Response.json(published)) as typeof fetch });
const signV1a = (id: string, timestamp: number, body: string) => `v1a,${sign(null, Buffer.from(`${id}.${timestamp}.${body}`), webhookKey.privateKey).toString('base64')}`;
let server: Server | undefined;
afterEach(() => server?.close());

/** Starts the receiver on a free port; returns a function that posts a call, signed unless told otherwise. */
async function start(options: Partial<ReceiverOptions> = {}) {
  const lines: string[] = [];
  server = createServer(createReceiver({ secret, log: (l) => lines.push(l), ...options }));
  await new Promise<void>((resolve) => server!.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  /** Signed with the secret (v1) unless told otherwise: `v1a` with the webhook key, `both`, or `false` for a forged one. */
  const send = (type: string, data: Record<string, unknown> | undefined, signed: boolean | 'v1a' | 'both' = true) => {
    const body = JSON.stringify({ type, data });
    const id = 'msg_test';
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = {
      v1a: signV1a(id, timestamp, body),
      both: `${signV1a(id, timestamp, body)} ${signWebhook(secret, id, timestamp, body)}`,
      true: signWebhook(secret, id, timestamp, body),
      false: 'v1,forged',
    }[String(signed) as 'v1a' | 'both' | 'true' | 'false'];
    return fetch(`http://127.0.0.1:${port}/webhook`, {
      method: 'POST',
      headers: { 'webhook-id': id, 'webhook-timestamp': String(timestamp), 'webhook-signature': signature },
      body,
    });
  };
  return { send, output: () => lines.join('\n') };
}

describe('dev webhook receiver', () => {
  it('prints e-mails with their link and code', async () => {
    const { send, output } = await start();

    const res = await send('email.send_verification', { to: 'ada@example.com', link: 'http://localhost:3000/#madauth_verify=T', code: '123456', site: 'localhost:3000' });

    expect(res.status).toBe(200);
    expect(output()).toContain('E-mail to ada@example.com: Confirm your e-mail address');
    expect(output()).toContain('Link: http://localhost:3000/#madauth_verify=T');
    expect(output()).toContain('Code: 123 456');
  });

  it('prints the sign-in e-mail of the e-mail link with its link and code', async () => {
    const { send, output } = await start();

    const res = await send('email.send_signin_link', { to: 'ada@example.com', link: 'http://localhost:3000/#madauth_signin=T', code: '989624', site: 'localhost:3000' });

    expect(res.status).toBe(200);
    expect(output()).toContain('E-mail to ada@example.com: Sign in (localhost:3000)');
    expect(output()).toContain('Link: http://localhost:3000/#madauth_signin=T');
    expect(output()).toContain('Code: 989 624');
  });

  it('prints an SMS code with its number and what it is for', async () => {
    const { send, output } = await start();

    expect((await send('sms.send_code', { to: '+41791234567', code: '258898', purpose: 'setup', site: 'localhost' })).status).toBe(200);
    expect((await send('sms.send_code', { to: '+41791234567', code: '355069', purpose: 'signin', site: 'localhost' })).status).toBe(200);
    expect((await send('sms.send_code', { to: '+41791234567', code: '000111', purpose: 'approve', site: 'localhost' })).status).toBe(200);

    expect(output()).toContain('SMS to +41791234567: Confirm your phone number (localhost)');
    expect(output()).toContain('Code: 258 898');
    expect(output()).toContain('SMS to +41791234567: Sign in (localhost)');
    expect(output()).toContain('Code: 355 069');
    expect(output()).toContain('SMS to +41791234567: Change your phone number (localhost)');
  });

  it('prints the e-mail to a new address with its link and code, and the notice to the former one', async () => {
    const { send, output } = await start();

    const res = await send('email.send_email_change', { to: 'ada@new.example', link: 'http://localhost:3000/#madauth_change=T', code: '424242', site: 'localhost:3000' });
    expect(res.status).toBe(200);
    expect(output()).toContain('E-mail to ada@new.example: Confirm your new e-mail address (localhost:3000)');
    expect(output()).toContain('Link: http://localhost:3000/#madauth_change=T');
    expect(output()).toContain('Code: 424 242');

    const notice = await send('email.send_email_changed', { to: 'ada@example.com', link: 'http://localhost:3000/', site: 'localhost:3000' });
    expect(notice.status).toBe(200);
    expect(output()).toContain('E-mail to ada@example.com: Your e-mail address was changed (localhost:3000)');
    expect(output()).toContain('Not you? http://localhost:3000/');
  });

  it('prints the notice of an impersonation and its event, with the reason', async () => {
    const { send, output } = await start();
    const about = { reason: 'Ticket 4711', startedAt: Date.UTC(2026, 11, 31, 14, 5), expiresAt: Date.UTC(2026, 11, 31, 14, 35) };

    const mail = await send('email.send_impersonated', { to: 'ada@example.com', user: { id: 'usr_1', name: 'Ada' }, site: 'localhost:3000', locale: 'en', ...about });
    expect(mail.status).toBe(200);
    expect(output()).toContain('E-mail to ada@example.com: Someone is using the app as you (localhost:3000)');
    expect(output()).toContain('  Reason: Ticket 4711');
    expect(output()).toContain('  Ends: ');

    const event = await send('user.impersonated', { user: { id: 'usr_1', email: 'ada@example.com' }, by: 'support@example.com', actorId: 'usr_2', session: { id: 'ses_1' }, ...about });
    expect(event.status).toBe(204);
    expect(output()).toContain('user.impersonated: ada@example.com (by: support@example.com, actorId: usr_2, reason: Ticket 4711');
    expect(output()).toContain('session: ses_1');
  });

  it('prints the e-mail for a user who has no password to reset, with how they sign in', async () => {
    const { send, output } = await start();

    const res = await send('email.send_password_reset_no_password', { to: 'ada@example.com', link: 'http://localhost:3000/', site: 'localhost:3000', methods: ['google'] });

    expect(res.status).toBe(200);
    expect(output()).toContain('E-mail to ada@example.com: You have no password to reset (localhost:3000), signs in with: google');
    expect(output()).toContain('Sign in: http://localhost:3000/');
  });

  it('prints the sign-in hint with how the user signs in, and the one for an address without an account', async () => {
    const { send, output } = await start();

    const hint = await send('email.send_sign_in_hint', { to: 'ada@example.com', link: 'http://localhost:3000/', site: 'localhost:3000', methods: ['passkey'], user: { id: 'usr_1', name: 'Ada' } });
    const none = await send('email.send_no_account', { to: 'nobody@example.com', link: 'http://localhost:3000/', site: 'localhost:3000' });

    expect(hint.status).toBe(200);
    expect(none.status).toBe(200);
    expect(output()).toContain('E-mail to ada@example.com: How you sign in (localhost:3000), signs in with: passkey');
    expect(output()).toContain('E-mail to nobody@example.com: There is no account for this address (localhost:3000)');
  });

  it('prints the "already registered" e-mail with how the user signs in', async () => {
    const { send, output } = await start();

    const res = await send('email.send_already_registered', { to: 'ada@example.com', link: 'http://localhost:3000/', site: 'localhost:3000', methods: ['google', 'password'] });

    expect(res.status).toBe(200);
    expect(output()).toContain('E-mail to ada@example.com: You already have an account (localhost:3000), signs in with: google, password');
  });

  it('rejects calls without a valid signature', async () => {
    const { send, output } = await start();

    expect((await send('email.send_verification', { to: 'ada@example.com' }, false)).status).toBe(401);
    expect(output()).toContain('wrong signature');
  });

  it("accepts calls signed with madAuth's webhook key (v1a), checked with its published keys alone", async () => {
    const { send, output } = await start({ secret: undefined, keys });

    expect((await send('user.signed_in', { user: { id: 'usr_1', email: 'ada@example.com' }, method: 'password' }, 'v1a')).status).toBe(204);
    expect((await send('user.signed_in', { user: { id: 'usr_1', email: 'ada@example.com' }, method: 'password' }, 'both')).status).toBe(204);
    // Without the secret, a v1 signature alone isn't enough.
    expect((await send('user.signed_in', { user: { id: 'usr_1' } }, true)).status).toBe(401);
    expect(output()).toContain('is WEBHOOK_KEYS_URL the /.well-known/webhook-keys.json of this madAuth server');
  });

  it('with the keys and the secret, accepts v1a, v1 or both: the way from the secret to the keys', async () => {
    const { send } = await start({ keys });

    for (const signed of ['v1a', true, 'both'] as const) {
      expect((await send('user.signed_in', { user: { id: 'usr_1', email: 'ada@example.com' } }, signed)).status).toBe(204);
    }
    expect((await send('user.signed_in', { user: { id: 'usr_1' } }, false)).status).toBe(401);
  });

  it('answers the sign-up check, optionally limited to some domains', async () => {
    const { send } = await start({ allowedDomains: ['example.com'] });

    expect(await (await send('user.signing_up', { email: 'ada@example.com' })).json()).toEqual({ allow: true });
    expect(await (await send('user.signing_up', { email: 'x@other.org' })).json()).toEqual({
      allow: false,
      message: 'Only addresses at example.com can sign up.',
    });
  });

  it('prints events', async () => {
    const { send, output } = await start();

    expect((await send('user.signed_in', { user: { id: 'usr_1', email: 'ada@example.com' }, method: 'password' })).status).toBe(204);
    expect(output()).toContain('user.signed_in: ada@example.com (password)');
    expect((await send('user.second_factor_enabled', { user: { id: 'usr_1', email: 'ada@example.com' }, method: 'sms', phone: '+41791234567' })).status).toBe(204);
    expect(output()).toContain('user.second_factor_enabled: ada@example.com (sms, phone: +41791234567)');
    expect((await send('user.signed_up', { user: { id: 'usr_1', email: 'ada@example.com' }, method: 'google' })).status).toBe(204);
    expect(output()).toContain('user.signed_up: ada@example.com (google)');
    expect((await send('user.recovery_code_used', { user: { id: 'usr_1', email: 'ada@example.com' }, remaining: 9 })).status).toBe(204);
    expect(output()).toContain('user.recovery_code_used: ada@example.com (remaining: 9)');
  });

  it("prints a session's id and device, and why it ended", async () => {
    const { send, output } = await start();
    const user = { id: 'usr_1', email: 'ada@example.com' };

    await send('user.signed_in', { user, method: 'password', session: { id: 'ses_1', browser: 'Firefox', os: 'macOS', ip: '203.0.113.7' } });
    await send('user.signed_in', { user, method: 'google', session: { id: 'ses_2', browser: null, os: null, ip: null } });
    await send('user.session_ended', { user, session: { id: 'ses_1' }, reason: 'ended', by: 'grace@example.com' });

    expect(output()).toContain('user.signed_in: ada@example.com (password, session: ses_1, from Firefox on macOS, 203.0.113.7)');
    expect(output()).toContain('user.signed_in: ada@example.com (google, session: ses_2, from an unknown device)');
    expect(output()).toContain('user.session_ended: ada@example.com (reason: ended, by: grace@example.com, session: ses_1)');
    await send('user.session_ended', { user, session: { id: 'ses_2' }, reason: 'ended', by: 'grace@example.com', byApiKey: { id: 'key_1', name: 'CI' } });
    expect(output()).toContain('user.session_ended: ada@example.com (reason: ended, by: grace@example.com, session: ses_2, byApiKey: CI (key_1))');
  });

  it('prints claim changes with the address, the claims and who set them', async () => {
    const { send, output } = await start();
    const data = { user: { id: 'usr_1', email: 'ada@example.com' }, by: 'grace@example.com' };

    expect((await send('user.claims_changed', { ...data, claims: { roles: ['admin', 'editor'] } })).status).toBe(204);
    // madAuth before 0.5 sent the address as `email`.
    expect((await send('user.claims_changed', { userId: 'usr_1', email: 'ada@example.com', by: 'grace@example.com', claims: {} })).status).toBe(204);

    expect(output()).toContain('user.claims_changed: ada@example.com now has {"roles":["admin","editor"]} (set by grace@example.com)');
    expect(output()).toContain('user.claims_changed: ada@example.com now has {} (set by grace@example.com)');
  });

  it('understands the names of a madAuth server from before 0.5', async () => {
    const { send, output } = await start({ allowedDomains: ['example.com'] });

    const mail = { to: 'ada@example.com', link: 'http://localhost:3000/#madauth_verify=T', code: '123456', site: 'localhost:3000' };
    const account = { to: 'ada@example.com', link: 'http://localhost:3000/', site: 'localhost:3000', methods: ['google'] };

    // All seven, each down its own path: a wrong entry would end as an event (204, one line) instead.
    for (const [type, data] of [
      ['email.verify', mail],
      ['email.reset', mail],
      ['email.signin', mail],
      ['email.already_registered', account],
      ['email.no_password', account],
      ['sms.code', { to: '+41791234567', code: '258898', purpose: 'setup', site: 'localhost' }],
    ] as const) {
      expect((await send(type, data)).status).toBe(200);
    }
    expect(await (await send('signup.before', { email: 'x@other.org' })).json()).toMatchObject({ allow: false });

    for (const line of [
      'E-mail to ada@example.com: Confirm your e-mail address (localhost:3000)',
      'E-mail to ada@example.com: Reset your password (localhost:3000)',
      'E-mail to ada@example.com: Sign in (localhost:3000)',
      'E-mail to ada@example.com: You already have an account (localhost:3000), signs in with: google',
      'E-mail to ada@example.com: You have no password to reset (localhost:3000), signs in with: google',
      'SMS to +41791234567: Confirm your phone number (localhost)',
      'Sign-up check for x@other.org (password): refused',
    ]) {
      expect(output()).toContain(line);
    }
  });

  it('answers 400 to a signed call without data, and keeps running', async () => {
    const { send } = await start();

    expect((await send('user.signed_in', undefined)).status).toBe(400);
    expect((await send('user.signed_in', { user: { id: 'usr_1' } })).status).toBe(204);
  });

  it("prints a GitHub user's sign-in method in e-mails, the sign-up check and events", async () => {
    const { send, output } = await start();

    expect((await send('email.send_already_registered', { to: 'ada@example.com', link: 'http://localhost:3000/', site: 'localhost:3000', methods: ['github'] })).status).toBe(200);
    expect(await (await send('user.signing_up', { email: 'ada@example.com', method: 'github' })).json()).toEqual({ allow: true });
    expect((await send('user.signed_in', { user: { id: 'usr_1', email: 'ada@example.com' }, method: 'github' })).status).toBe(204);

    expect(output()).toContain('You already have an account (localhost:3000), signs in with: github');
    expect(output()).toContain('Sign-up check for ada@example.com (github): allowed');
    expect(output()).toContain('user.signed_in: ada@example.com (github)');
  });
});
