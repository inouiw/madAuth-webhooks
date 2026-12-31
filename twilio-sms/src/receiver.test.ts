// The part all receivers share, with a service that only records. A shared copy, like receiver.ts.
import { generateKeyPairSync, sign } from 'node:crypto';
import { generateWebhookSecret, signWebhook } from '@madauth/server/webhook';
import { describe, expect, it, vi } from 'vitest';
import { apiUrlFromEnv, createReceiver, request, signatureFromEnv, type RawCall, type ReceiverOptions, type SendResult } from './receiver.js';
import type { Mail } from './templates.js';
import type { Sms } from './webhook.js';

const secret = generateWebhookSecret();
const webhookKey = generateKeyPairSync('ed25519');
const KEYS_URL = 'https://example.com/.well-known/webhook-keys.json';
const keysFetch = (async () => Response.json({ keys: [{ ...webhookKey.publicKey.export({ format: 'jwk' }), alg: 'Ed25519', use: 'sig', kid: 'k1' }] })) as typeof fetch;
const nowSeconds = () => Math.floor(Date.now() / 1000);

/** A call as madAuth sends it, signed with the secret (v1) or the webhook key (v1a). */
function call(type: string, data?: unknown, { by = 'v1', timestamp = nowSeconds() }: { by?: 'v1' | 'v1a'; timestamp?: number } = {}): RawCall {
  const body = JSON.stringify({ type, data });
  const signature =
    by === 'v1' ? signWebhook(secret, 'msg_1', timestamp, body) : `v1a,${sign(null, Buffer.from(`msg_1.${timestamp}.${body}`), webhookKey.privateKey).toString('base64')}`;
  return { headers: { 'webhook-id': 'msg_1', 'webhook-timestamp': String(timestamp), 'webhook-signature': signature }, body };
}

function setup(options: Partial<ReceiverOptions> = {}, result: SendResult = { ok: true }) {
  const sendMail = vi.fn(async (_mail: Mail, _signal: AbortSignal) => result);
  const sendSms = vi.fn(async (_sms: Sms, _signal: AbortSignal) => result);
  const log = { error: vi.fn(), warn: vi.fn() };
  const receive = createReceiver({ secret, sendMail, sendSms, ...options });
  return { sendMail, sendSms, log, receive: (raw: RawCall) => receive(raw, log) };
}

const withCode = { to: 'ada@example.com', link: 'https://app.example.com/#madauth_x=T', code: '123456', site: 'app.example.com' };
const account = { to: 'ada@example.com', link: 'https://app.example.com/', site: 'app.example.com', methods: ['google'] };
const sms = { to: '+41791234567', code: '355069', purpose: 'signin', site: 'app.example.com' };

describe('the calls', () => {
  it('sends the notice of an impersonation, which has no link', async () => {
    const { receive, sendMail } = setup();
    const data = { to: 'ada@example.com', site: 'app.example.com', reason: 'Ticket 4711', startedAt: 1, expiresAt: 2, locale: 'en' };

    expect(await receive(call('email.send_impersonated', data))).toEqual({ status: 200 });
    expect(sendMail.mock.calls[0]![0]).toMatchObject({ to: 'ada@example.com', subject: 'Support access to your account on app.example.com', text: expect.stringContaining('Reason: Ticket 4711') });
    expect((await receive(call('email.send_impersonated', { ...data, to: undefined }))).status).toBe(400);
  });

  it.each([
    ['email.send_verification', withCode, 'Confirm your e-mail address for app.example.com'],
    ['email.send_password_reset', withCode, 'Reset your password for app.example.com'],
    ['email.send_signin_link', withCode, 'Sign in to app.example.com'],
    ['email.send_email_change', withCode, 'Confirm your new e-mail address for app.example.com'],
    ['email.send_already_registered', account, 'You already have an account on app.example.com'],
    ['email.send_password_reset_no_password', account, 'You sign in to app.example.com with Google'],
    ['email.send_email_changed', account, 'Your e-mail address for app.example.com was changed'],
    ['email.send_sign_in_hint', account, 'How you sign in to app.example.com'],
    ['email.send_no_account', account, 'No account on app.example.com for this e-mail address'],
    // The names before madAuth 0.5.
    ['email.verify', withCode, 'Confirm your e-mail address for app.example.com'],
    ['email.reset', withCode, 'Reset your password for app.example.com'],
    ['email.signin', withCode, 'Sign in to app.example.com'],
    ['email.already_registered', account, 'You already have an account on app.example.com'],
    ['email.no_password', account, 'You sign in to app.example.com with Google'],
  ])('sends %s', async (type, data, subject) => {
    const { receive, sendMail, sendSms } = setup();

    expect(await receive(call(type, data))).toEqual({ status: 200 });
    const mail = sendMail.mock.calls[0]![0];
    expect(mail).toMatchObject({ to: 'ada@example.com', subject });
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain(data.link);
      if ('code' in data) expect(part).toContain('123 456');
    }
    expect(sendSms).not.toHaveBeenCalled();
  });

  it.each(['sms.send_code', 'sms.code'])('sends %s', async (type) => {
    const { receive, sendMail, sendSms } = setup();

    expect(await receive(call(type, sms))).toEqual({ status: 200 });
    expect(sendSms.mock.calls[0]![0]).toEqual({ to: '+41791234567', text: '355 069 is your code to sign in for app.example.com. It is valid for 10 minutes.' });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('allows the sign-up check and accepts events without sending', async () => {
    const { receive, sendMail, sendSms } = setup();

    for (const type of ['user.signing_up', 'user.signed_up', 'email.verified', 'sms.enabled']) {
      expect(await receive(call(type, { user: { id: 'usr_1' } }))).toEqual({ status: 204 });
    }
    expect(sendMail).not.toHaveBeenCalled();
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('answers 502 when the service does not accept the message, and logs why', async () => {
    const { receive, log } = setup({}, { ok: false, reason: 'the domain is not verified' });

    expect(await receive(call('email.send_verification', withCode))).toEqual({ status: 502 });
    expect(await receive(call('sms.send_code', sms))).toEqual({ status: 502 });
    expect(log.error).toHaveBeenCalledWith('"email.send_verification" to ada@example.com was not sent: the domain is not verified');
  });

  it('answers 400 to what it cannot send, so madAuth does not count it as sent', async () => {
    const { receive, sendMail, sendSms, log } = setup();

    for (const [type, data] of [
      ['email.send_magic', withCode],
      ['sms.magic', sms],
      ['email.send_verification', { ...withCode, to: undefined }],
      ['email.send_verification', { ...withCode, link: undefined }],
      ['sms.send_code', { ...sms, to: '' }],
      ['sms.send_code', { ...sms, code: undefined }],
    ] as const) {
      expect(await receive(call(type, data))).toEqual({ status: 400 });
    }
    expect(log.error).toHaveBeenCalledTimes(6);
    expect(await receive(call('email.send_verification'))).toEqual({ status: 400 });
    expect(sendMail).not.toHaveBeenCalled();
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('answers 400 to a message it is not set up for, and logs what to do', async () => {
    const { receive, log } = setup({ sendMail: { missing: 'no e-mails here' }, sendSms: { missing: 'no SMS here' } });

    expect(await receive(call('email.send_verification', withCode))).toEqual({ status: 400 });
    expect(await receive(call('sms.send_code', sms))).toEqual({ status: 400 });
    expect(log.error.mock.calls).toEqual([['no e-mails here'], ['no SMS here']]);
  });
});

describe('the signature', () => {
  const refused = async (options: Partial<ReceiverOptions>, raw: RawCall, status: number) => {
    const { receive, sendMail } = setup(options);
    expect(await receive(raw)).toEqual({ status });
    expect(sendMail).not.toHaveBeenCalled();
  };

  it('checks v1a with the published keys alone', async () => {
    const { receive, sendMail } = setup({ secret: undefined, webhookKeysUrl: KEYS_URL, fetch: keysFetch });

    expect(await receive(call('email.send_verification', withCode, { by: 'v1a' }))).toEqual({ status: 200 });
    expect(await receive(call('email.send_verification', withCode, { by: 'v1' }))).toEqual({ status: 401 });
    expect(sendMail).toHaveBeenCalledOnce();
  });

  it('accepts either signature with both', async () => {
    const { receive } = setup({ webhookKeysUrl: KEYS_URL, fetch: keysFetch });

    expect(await receive(call('email.send_verification', withCode, { by: 'v1a' }))).toEqual({ status: 200 });
    expect(await receive(call('email.send_verification', withCode, { by: 'v1' }))).toEqual({ status: 200 });
  });

  it('refuses with 401 a call that is not signed, changed, or older or newer than five minutes', async () => {
    const good = call('email.send_verification', withCode);
    await refused({}, { headers: {}, body: good.body }, 401);
    await refused({}, { ...good, body: good.body.replace('ada@', 'eve@') }, 401);
    for (const by of ['v1', 'v1a'] as const) {
      for (const timestamp of [nowSeconds() - 301, nowSeconds() + 330]) {
        await refused({ webhookKeysUrl: KEYS_URL, fetch: keysFetch }, call('email.send_verification', withCode, { by, timestamp }), 401);
      }
    }
  });

  it("answers 503, not 401, while madAuth's keys can't be fetched", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const down = (async () => new Response(null, { status: 503 })) as typeof fetch;
    await refused({ secret: undefined, webhookKeysUrl: KEYS_URL, fetch: down }, call('email.send_verification', withCode, { by: 'v1a' }), 503);
  });

  it('refuses every call with 500 when nothing checks them', async () => {
    await refused({ secret: undefined }, call('email.send_verification', withCode), 500);
    await refused({ secret: undefined, webhookKeysUrl: 'http://example.com/keys.json' }, call('email.send_verification', withCode), 500);
  });

  it('comes from WEBHOOK_KEYS_URL and WEBHOOK_SECRET', () => {
    expect(signatureFromEnv({ WEBHOOK_KEYS_URL: ` ${KEYS_URL} `, WEBHOOK_SECRET: '' })).toEqual({ webhookKeysUrl: KEYS_URL, secret: undefined });
    expect(signatureFromEnv({ WEBHOOK_SECRET: secret })).toEqual({ webhookKeysUrl: undefined, secret });
    expect(signatureFromEnv({})).toEqual({ problem: expect.stringContaining('nothing checks the calls') });
    expect(signatureFromEnv({ WEBHOOK_SECRET: 'secret' })).toEqual({ problem: expect.stringContaining('must start with "whsec_"') });
    expect(signatureFromEnv({ WEBHOOK_KEYS_URL: 'http://example.com/keys.json' })).toEqual({ problem: expect.stringContaining('must be https') });
  });
});

describe('requests to a service', () => {
  it('follow no redirect, and say what the service answered', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"message":"bad"}', { status: 403 }));

    expect(await request(fetchImpl, 'https://api.example.com/x', { method: 'POST' })).toEqual({ ok: false, reason: 'api.example.com answered HTTP 403: {"message":"bad"}' });
    expect(fetchImpl).toHaveBeenCalledWith('https://api.example.com/x', { method: 'POST', redirect: 'error' });
  });

  it('say that a service could not be reached or was too slow', async () => {
    const failing = (error: Error) => (async () => Promise.reject(error)) as typeof fetch;

    expect(await request(failing(new TypeError('fetch failed', { cause: new Error('ECONNREFUSED') })), 'https://api.example.com/x', {})).toEqual({
      ok: false,
      reason: 'api.example.com: fetch failed (ECONNREFUSED)',
    });
    expect(await request(failing(new DOMException('late', 'TimeoutError')), 'https://api.example.com/x', {})).toEqual({ ok: false, reason: 'api.example.com did not answer in time' });
  });

  it('go to https only, or to this machine', () => {
    expect(apiUrlFromEnv({}, 'API', 'https://api.example.com')).toEqual({ url: 'https://api.example.com' });
    expect(apiUrlFromEnv({ API: 'https://eu.example.com/' }, 'API')).toEqual({ url: 'https://eu.example.com' });
    expect(apiUrlFromEnv({ API: 'http://localhost:9000' }, 'API')).toEqual({ url: 'http://localhost:9000' });
    expect(apiUrlFromEnv({ API: 'http://api.example.com' }, 'API')).toHaveProperty('problem');
    expect(apiUrlFromEnv({}, 'API')).toHaveProperty('problem');
  });
});
