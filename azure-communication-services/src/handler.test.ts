import { HttpRequest } from '@azure/functions';
import { generateWebhookSecret, signWebhook } from '@madauth/server/webhook';
import { describe, expect, it, vi } from 'vitest';
import { managedIdentity } from './acs.js';
import { receiverFromEnv } from './config.js';
import { createHandler } from './handler.js';
import type { Env } from './receiver.js';

const secret = generateWebhookSecret();
const ENV = {
  WEBHOOK_SECRET: secret,
  ACS_ENDPOINT: 'https://example.communication.azure.com/',
  MAIL_FROM: 'no-reply@example.com',
  SMS_FROM: '+18001110000',
  IDENTITY_ENDPOINT: 'http://169.254.129.2:8081/msi/token',
  IDENTITY_HEADER: 'identity-header',
};
const reset = { to: 'ada@example.com', link: 'https://app.example.com/#madauth_reset=T', code: '123456', site: 'app.example.com', user: { id: 'usr_1', name: 'Zoë' } };
const sms = { to: '+41791234567', code: '355069', purpose: 'signin', site: 'app.example.com' };

function call(type: string, data: unknown): HttpRequest {
  const body = JSON.stringify({ type, data });
  const timestamp = Math.floor(Date.now() / 1000);
  return new HttpRequest({
    method: 'POST',
    url: 'https://example.azurewebsites.net/api/webhook',
    headers: { 'webhook-id': 'msg_1', 'webhook-timestamp': String(timestamp), 'webhook-signature': signWebhook(secret, 'msg_1', timestamp, body) },
    body: { string: body },
  });
}

const tokenAnswer = (expiresInSeconds = 86_400) => Response.json({ access_token: 'token', expires_on: String(Math.floor(Date.now() / 1000) + expiresInSeconds), token_type: 'Bearer' });
const isTokenRequest = (url: string) => url.startsWith(ENV.IDENTITY_ENDPOINT);

function setup(answer: () => Response, env: Env = ENV, token: () => Response = tokenAnswer) {
  const fetchImpl = vi.fn(async (url: string, _init: RequestInit) => (isTokenRequest(url) ? token() : answer()));
  const handler = createHandler(receiverFromEnv(env, fetchImpl as unknown as typeof fetch));
  const context = { error: vi.fn(), warn: vi.fn() };
  return {
    context,
    handle: (request: HttpRequest) => handler(request, context),
    tokenRequests: () => fetchImpl.mock.calls.filter(([url]) => isTokenRequest(url)),
    requests: () => fetchImpl.mock.calls.filter(([url]) => !isTokenRequest(url)),
  };
}

const queued = () => Response.json({ id: 'op1', status: 'Running' }, { status: 202 });
const smsOutcome = (outcome: object) => () => Response.json({ value: [{ to: sms.to, ...outcome }] }, { status: 202 });

describe('Azure Communication Services', () => {
  it('gets the e-mail with the token of the managed identity, without tracking', async () => {
    const { handle, requests, tokenRequests } = setup(queued);

    expect(await handle(call('email.send_password_reset', reset))).toEqual({ status: 200 });

    const [tokenUrl, tokenInit] = tokenRequests()[0]!;
    expect(Object.fromEntries(new URL(tokenUrl).searchParams)).toEqual({ resource: 'https://communication.azure.com/', 'api-version': '2019-08-01' });
    expect(tokenInit.headers).toEqual({ 'X-IDENTITY-HEADER': 'identity-header' });
    const [url, init] = requests()[0]!;
    expect(url).toBe('https://example.communication.azure.com/emails:send?api-version=2025-09-01');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ Authorization: 'Bearer token', 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body as string)).toEqual({
      senderAddress: 'no-reply@example.com',
      recipients: { to: [{ address: 'ada@example.com' }] },
      content: { subject: 'Reset your password for app.example.com', plainText: expect.stringContaining(reset.link), html: expect.stringContaining(reset.link) },
      userEngagementTrackingDisabled: true,
    });
  });

  it('gets the SMS code', async () => {
    const { handle, requests } = setup(smsOutcome({ messageId: 'm1', httpStatusCode: 202, successful: true }));

    expect(await handle(call('sms.send_code', sms))).toEqual({ status: 200 });
    const [url, init] = requests()[0]!;
    expect(url).toBe('https://example.communication.azure.com/sms?api-version=2026-01-23');
    expect(JSON.parse(init.body as string)).toEqual({
      from: '+18001110000',
      smsRecipients: [{ to: '+41791234567' }],
      message: '355 069 is your code to sign in for app.example.com. It is valid for 10 minutes.',
    });
  });

  it('refusing the SMS is a 502, although Azure answers 202 for the request as a whole', async () => {
    const { handle, context } = setup(smsOutcome({ httpStatusCode: 400, errorMessage: 'Invalid To phone number format.', successful: false }));

    expect(await handle(call('sms.send_code', sms))).toEqual({ status: 502 });
    expect(context.error).toHaveBeenCalledWith(expect.stringContaining('Invalid To phone number format.'));
    expect(await setup(() => new Response(null, { status: 202 })).handle(call('sms.send_code', sms))).toEqual({ status: 502 });
  });

  it('refusing the e-mail, or no token, is a 502', async () => {
    const refused = setup(() => Response.json({ error: { code: 'DomainNotLinked', message: 'The specified sender domain has not been linked.' } }, { status: 404 }));
    expect(await refused.handle(call('email.send_password_reset', reset))).toEqual({ status: 502 });
    expect(refused.context.error).toHaveBeenCalledWith(expect.stringContaining('DomainNotLinked'));

    const noToken = setup(queued, ENV, () => new Response('no identity', { status: 400 }));
    expect(await noToken.handle(call('email.send_password_reset', reset))).toEqual({ status: 502 });
    expect(noToken.requests()).toEqual([]);
    expect(noToken.context.error).toHaveBeenCalledWith(expect.stringContaining('no token of the managed identity'));
  });

  it('is asked with a kept token until five minutes before it expires', async () => {
    const start = Date.now();
    const clock = { now: start };
    const fetchImpl = vi.fn(async () => tokenAnswer(3600));
    const token = managedIdentity({ endpoint: ENV.IDENTITY_ENDPOINT, header: 'h', clientId: 'client-1', fetch: fetchImpl as unknown as typeof fetch, now: () => clock.now });
    const { signal } = new AbortController();

    await token(signal);
    clock.now = start + 54 * 60_000;
    expect(await token(signal)).toEqual({ ok: true, token: 'token' });
    expect(fetchImpl).toHaveBeenCalledOnce();
    clock.now = start + 56 * 60_000;
    await token(signal);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String((fetchImpl.mock.calls as unknown[][])[0]![0])).toContain('client_id=client-1');
  });
});

describe('the function', () => {
  it('refuses a call that madAuth did not sign, and logs it with the invocation', async () => {
    const { handle, context, requests } = setup(queued);
    const forged = new HttpRequest({ method: 'POST', url: 'https://example.azurewebsites.net/api/webhook', headers: {}, body: { string: '{}' } });

    expect(await handle(forged)).toEqual({ status: 401 });
    expect(context.warn).toHaveBeenCalledWith(expect.stringContaining('wrong signature'));
    expect(requests()).toEqual([]);
  });

  it('answers 400 to an e-mail or SMS without its sender set', async () => {
    expect(await setup(queued, { ...ENV, MAIL_FROM: '' }).handle(call('email.send_password_reset', reset))).toEqual({ status: 400 });
    expect(await setup(queued, { ...ENV, SMS_FROM: '' }).handle(call('sms.send_code', sms))).toEqual({ status: 400 });
  });

  it.each([
    [{ ...ENV, WEBHOOK_SECRET: '' }, 'nothing checks the calls'],
    [{ ...ENV, ACS_ENDPOINT: '' }, 'Set ACS_ENDPOINT'],
    [{ ...ENV, ACS_ENDPOINT: 'http://example.communication.azure.com' }, 'must be an https URL'],
    [{ ...ENV, MAIL_FROM: '', SMS_FROM: '' }, 'Set MAIL_FROM'],
    [{ ...ENV, MAIL_FROM: '"Example" <no-reply@example.com>' }, 'must be an address alone'],
    [{ ...ENV, IDENTITY_HEADER: '' }, 'no managed identity'],
  ])('refuses every call with 500 and says what is wrong with the settings: %#', async (env, problem) => {
    const { handle, context } = setup(queued, env);
    expect(await handle(call('email.send_password_reset', reset))).toEqual({ status: 500 });
    expect(context.error).toHaveBeenCalledWith(expect.stringContaining(problem));
  });
});
