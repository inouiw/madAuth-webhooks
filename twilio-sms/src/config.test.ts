import { generateWebhookSecret, signWebhook } from '@madauth/server/webhook';
import { describe, expect, it, vi } from 'vitest';
import { receiverFromEnv } from './config.js';
import type { Env, RawCall } from './receiver.js';

const secret = generateWebhookSecret();
const ACCOUNT = `AC${'0'.repeat(32)}`;
const KEY = `SK${'1'.repeat(32)}`;
const ENV = { WEBHOOK_SECRET: secret, TWILIO_ACCOUNT_SID: ACCOUNT, TWILIO_API_KEY_SID: KEY, TWILIO_API_KEY_SECRET: 'key-secret', TWILIO_FROM: '+15551234567' };
const sms = { to: '+41791234567', code: '355069', purpose: 'signin', site: 'app.example.com' };
const mail = { to: 'ada@example.com', link: 'https://app.example.com/#madauth_reset=T', code: '123456', site: 'app.example.com' };

function call(type: string, data: unknown): RawCall {
  const body = JSON.stringify({ type, data });
  const timestamp = Math.floor(Date.now() / 1000);
  return {
    headers: { host: 'receiver.example.com', 'content-type': 'application/json', 'webhook-id': 'msg_1', 'webhook-timestamp': String(timestamp), 'webhook-signature': signWebhook(secret, 'msg_1', timestamp, body) },
    body,
  };
}

async function run(env: Env, raw: RawCall, answer: () => Response | Promise<Response>) {
  const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => answer());
  const config = receiverFromEnv(env, fetchImpl as unknown as typeof fetch);
  if ('problem' in config) throw new Error(config.problem);
  const log = { error: vi.fn(), warn: vi.fn() };
  return { reply: await config.receiver(raw, log), requests: fetchImpl.mock.calls, log };
}

const queued = () => Response.json({ sid: 'SM1', status: 'queued', error_code: null, error_message: null }, { status: 201 });

describe('Twilio', () => {
  it('gets the SMS code', async () => {
    const { reply, requests } = await run(ENV, call('sms.send_code', sms), queued);

    expect(reply).toEqual({ status: 200 });
    expect(requests).toHaveLength(1);
    const [url, init] = requests[0]!;
    expect(url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT}/Messages.json`);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ Authorization: `Basic ${Buffer.from(`${KEY}:key-secret`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' });
    expect(Object.fromEntries(new URLSearchParams(init.body as string))).toEqual({
      To: '+41791234567',
      From: '+15551234567',
      Body: '355 069 is your code to sign in for app.example.com. It is valid for 10 minutes.',
    });
  });

  it('sends through a Messaging Service, and in another region', async () => {
    const service = `MG${'a'.repeat(32)}`;
    const { requests } = await run({ ...ENV, TWILIO_FROM: service, TWILIO_API_URL: 'https://api.dublin.ie1.twilio.com' }, call('sms.send_code', sms), queued);

    expect(requests[0]![0]).toMatch(/^https:\/\/api\.dublin\.ie1\.twilio\.com\/2010-04-01\//);
    const body = new URLSearchParams(requests[0]![1].body as string);
    expect(body.get('MessagingServiceSid')).toBe(service);
    expect(body.has('From')).toBe(false);
  });

  it('refusing the SMS is a 502, and its reason is logged', async () => {
    const refusals = [
      () => Response.json({ code: 21408, message: 'Permission to send an SMS has not been enabled', status: 400 }, { status: 400 }),
      () => Response.json({ status: 'failed', error_code: 21408, error_message: 'Permission to send an SMS has not been enabled' }, { status: 201 }),
    ];
    for (const answer of refusals) {
      const { reply, log } = await run(ENV, call('sms.send_code', sms), answer);
      expect(reply).toEqual({ status: 502 });
      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Permission to send'));
    }
  });
});

describe('the other calls', () => {
  const OTHER = { ...ENV, OTHER_CALLS_URL: 'https://mailer.example.com/webhook' };

  it('go to OTHER_CALLS_URL unchanged and with their signature, and its answer goes back', async () => {
    const signUp = call('user.signing_up', { email: 'ada@example.com' });
    const { reply, requests } = await run(OTHER, signUp, () => Response.json({ allow: false, message: 'No.' }));

    expect(reply).toEqual({ status: 200, body: '{"allow":false,"message":"No."}' });
    const [url, init] = requests[0]!;
    expect(url).toBe('https://mailer.example.com/webhook');
    expect(init.body).toBe(signUp.body);
    const { host: _host, ...passedOn } = signUp.headers;
    expect(init.headers).toEqual(passedOn);
    expect(init.redirect).toBe('error');
  });

  it('keep the status of the receiver there', async () => {
    expect((await run(OTHER, call('email.send_verification', mail), () => new Response(null, { status: 200 }))).reply.status).toBe(200);
    expect((await run(OTHER, call('email.send_verification', mail), () => new Response(null, { status: 502 }))).reply.status).toBe(502);
  });

  it('are a 502 while the receiver there cannot be reached: a sign-up must not count as allowed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await run(OTHER, call('user.signing_up', {}), async () => Promise.reject(new TypeError('fetch failed')))).reply).toEqual({ status: 502 });
  });

  it('are not passed on without a valid signature, nor is an SMS code', async () => {
    const forged = await run(OTHER, { ...call('email.send_verification', mail), body: '{}' }, queued);
    expect(forged.reply).toEqual({ status: 401 });
    expect(forged.requests).toEqual([]);

    const code = await run(OTHER, call('sms.code', sms), queued);
    expect(code.requests.map(([url]) => new URL(url).host)).toEqual(['api.twilio.com']);
  });

  it('without OTHER_CALLS_URL, an e-mail is a 400 and events are accepted', async () => {
    const email = await run(ENV, call('email.send_verification', mail), queued);
    expect(email.reply).toEqual({ status: 400 });
    expect(email.log.error).toHaveBeenCalledWith(expect.stringContaining('OTHER_CALLS_URL'));
    expect((await run(ENV, call('user.signed_in', { user: { id: 'usr_1' } }), queued)).reply).toEqual({ status: 204 });
  });
});

describe('the settings', () => {
  it.each([
    [{ ...ENV, WEBHOOK_SECRET: '' }, 'nothing checks the calls'],
    [{ ...ENV, TWILIO_ACCOUNT_SID: '../x' }, 'TWILIO_ACCOUNT_SID'],
    [{ ...ENV, TWILIO_API_KEY_SID: ACCOUNT }, 'TWILIO_API_KEY_SID'],
    [{ ...ENV, TWILIO_API_KEY_SECRET: '' }, 'TWILIO_API_KEY_SECRET'],
    [{ ...ENV, TWILIO_FROM: '' }, 'TWILIO_FROM'],
    [{ ...ENV, TWILIO_API_URL: 'http://api.twilio.com' }, 'TWILIO_API_URL must be an https URL'],
    [{ ...ENV, OTHER_CALLS_URL: 'http://mailer.example.com' }, 'OTHER_CALLS_URL must be https'],
  ])('are checked at the start: %#', (env, problem) => {
    expect(receiverFromEnv(env)).toEqual({ problem: expect.stringContaining(problem) });
  });
});
