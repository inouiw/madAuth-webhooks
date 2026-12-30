import { generateWebhookSecret, signWebhook } from '@madauth/server/webhook';
import { describe, expect, it, vi } from 'vitest';
import { receiverFromEnv } from './config.js';
import type { Env, RawCall } from './receiver.js';
import { parseSender } from './services.js';

const secret = generateWebhookSecret();
const SENDGRID = { WEBHOOK_SECRET: secret, MAIL_FROM: '"Example" <no-reply@example.com>', SENDGRID_API_KEY: 'SG.key' };
const POSTMARK = { WEBHOOK_SECRET: secret, MAIL_FROM: '"Example" <no-reply@example.com>', POSTMARK_SERVER_TOKEN: 'token' };
const reset = { to: 'ada@example.com', link: 'https://app.example.com/#madauth_reset=T', code: '123456', site: 'app.example.com' };

function call(type: string, data: unknown): RawCall {
  const body = JSON.stringify({ type, data });
  const timestamp = Math.floor(Date.now() / 1000);
  return { headers: { 'webhook-id': 'msg_1', 'webhook-timestamp': String(timestamp), 'webhook-signature': signWebhook(secret, 'msg_1', timestamp, body) }, body };
}

/** The answer to one call, and the requests the service got. */
async function run(env: Env, answer: () => Response, data: unknown = reset, type = 'email.send_password_reset') {
  const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => answer());
  const config = receiverFromEnv(env, fetchImpl as unknown as typeof fetch);
  if ('problem' in config) throw new Error(config.problem);
  const log = { error: vi.fn(), warn: vi.fn() };
  const reply = await config.receiver(call(type, data), log);
  const requests = fetchImpl.mock.calls.map(([url, init]) => ({ url, init, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) }));
  return { reply, requests, log };
}

describe('SendGrid', () => {
  it('gets the e-mail, without tracking', async () => {
    const { reply, requests } = await run(SENDGRID, () => new Response(null, { status: 202 }));

    expect(reply).toEqual({ status: 200 });
    expect(requests).toHaveLength(1);
    const [{ url, init, headers, body }] = requests as [(typeof requests)[number]];
    expect(url).toBe('https://api.sendgrid.com/v3/mail/send');
    expect(init.method).toBe('POST');
    expect(headers).toEqual({ Authorization: 'Bearer SG.key', 'Content-Type': 'application/json' });
    expect(body).toEqual({
      personalizations: [{ to: [{ email: 'ada@example.com' }] }],
      from: { email: 'no-reply@example.com', name: 'Example' },
      subject: 'Reset your password for app.example.com',
      content: [
        { type: 'text/plain', value: expect.stringContaining(reset.link) },
        { type: 'text/html', value: expect.stringContaining(reset.link) },
      ],
      tracking_settings: { click_tracking: { enable: false, enable_text: false }, open_tracking: { enable: false }, subscription_tracking: { enable: false } },
    });
  });

  it('can be its EU region', async () => {
    const { requests } = await run({ ...SENDGRID, SENDGRID_API_URL: 'https://api.eu.sendgrid.com/' }, () => new Response(null, { status: 202 }));
    expect(requests[0]!.url).toBe('https://api.eu.sendgrid.com/v3/mail/send');
  });

  it('refusing the e-mail is a 502, and its reason is logged', async () => {
    const { reply, log } = await run(SENDGRID, () => Response.json({ errors: [{ message: 'The from address does not match a verified Sender Identity.' }] }, { status: 403 }));

    expect(reply).toEqual({ status: 502 });
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('verified Sender Identity'));
  });
});

describe('Postmark', () => {
  const accepted = () => Response.json({ To: 'ada@example.com', MessageID: 'm1', ErrorCode: 0, Message: 'OK' });

  it('gets the e-mail, without tracking', async () => {
    const { reply, requests } = await run(POSTMARK, accepted);

    expect(reply).toEqual({ status: 200 });
    expect(requests).toHaveLength(1);
    const [{ url, init, headers, body }] = requests as [(typeof requests)[number]];
    expect(url).toBe('https://api.postmarkapp.com/email');
    expect(init.method).toBe('POST');
    expect(headers).toEqual({ 'X-Postmark-Server-Token': 'token', 'Content-Type': 'application/json', Accept: 'application/json' });
    expect(body).toEqual({
      From: '"Example" <no-reply@example.com>',
      To: 'ada@example.com',
      Subject: 'Reset your password for app.example.com',
      TextBody: expect.stringContaining(reset.link),
      HtmlBody: expect.stringContaining(reset.link),
      MessageStream: 'outbound',
      TrackOpens: false,
      TrackLinks: 'None',
    });
  });

  it('uses the message stream that is set', async () => {
    const { requests } = await run({ ...POSTMARK, POSTMARK_MESSAGE_STREAM: 'sign-in' }, accepted);
    expect(requests[0]!.body.MessageStream).toBe('sign-in');
  });

  it('refusing the e-mail is a 502, also inside a 200', async () => {
    const refused = { ErrorCode: 406, Message: 'You tried to send to a recipient that has been marked as inactive.' };
    for (const status of [422, 200]) {
      const { reply, log } = await run(POSTMARK, () => Response.json(refused, { status }));
      expect(reply).toEqual({ status: 502 });
      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('marked as inactive'));
    }
  });

  it('is not given an address it would read as several: the code would go to another one', async () => {
    const { reply, requests } = await run(POSTMARK, accepted, { ...reset, to: 'x,ada@example.com' });
    expect(reply).toEqual({ status: 502 });
    expect(requests).toEqual([]);
  });
});

describe('the settings', () => {
  it.each([
    [{ ...SENDGRID, WEBHOOK_SECRET: '' }, 'nothing checks the calls'],
    [{ ...SENDGRID, SENDGRID_API_KEY: ' ' }, 'Set SENDGRID_API_KEY or POSTMARK_SERVER_TOKEN'],
    [{ ...SENDGRID, ...POSTMARK }, 'Both SENDGRID_API_KEY and POSTMARK_SERVER_TOKEN'],
    [{ ...SENDGRID, MAIL_FROM: 'Example' }, 'Set MAIL_FROM'],
    [{ ...SENDGRID, SENDGRID_API_URL: 'http://api.sendgrid.com' }, 'SENDGRID_API_URL must be an https URL'],
  ])('are checked at the start: %#', (env, problem) => {
    expect(receiverFromEnv(env)).toEqual({ problem: expect.stringContaining(problem) });
  });

  it('an SMS code is a 400, since madAuth must not count it as sent', async () => {
    const { reply, requests } = await run(SENDGRID, () => new Response(null, { status: 202 }), { to: '+41791234567', code: '355069', site: 'app.example.com' }, 'sms.send_code');
    expect(reply).toEqual({ status: 400 });
    expect(requests).toEqual([]);
  });

  it.each([
    ['no-reply@example.com', { email: 'no-reply@example.com' }],
    ['<no-reply@example.com>', { email: 'no-reply@example.com' }],
    ['Example App <no-reply@example.com>', { email: 'no-reply@example.com', name: 'Example App' }],
    ['"Example, Inc." <no-reply@example.com>', { email: 'no-reply@example.com', name: 'Example, Inc.' }],
    ['a@example.com, b@example.com', null],
    ['Example', null],
    ['', null],
  ])('reads the sender %j', (from, sender) => {
    expect(parseSender(from)).toEqual(sender);
  });
});
