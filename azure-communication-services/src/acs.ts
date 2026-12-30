// Azure Communication Services over its REST API, signed in with the function app's managed identity: no key to keep.
import { jsonObject, request, type Send, type SendResult } from './receiver.js';
import type { Mail } from './templates.js';
import type { Sms } from './webhook.js';

type Token = { ok: true; token: string } | { ok: false; reason: string };

export interface IdentityOptions {
  /** IDENTITY_ENDPOINT and IDENTITY_HEADER, which Azure sets in an app with a managed identity. */
  endpoint: string;
  header: string;
  /** The client ID of a user-assigned identity; the system-assigned one without it. */
  clientId?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

/**
 * Tokens of the managed identity for Azure Communication Services, kept until shortly before they expire:
 * https://learn.microsoft.com/azure/app-service/overview-managed-identity#rest-endpoint-reference
 */
export function managedIdentity(options: IdentityOptions): (signal: AbortSignal) => Promise<Token> {
  const now = options.now ?? Date.now;
  // The slash at the end belongs to the resource's name, as in Microsoft's SDKs.
  const query = new URLSearchParams({ resource: 'https://communication.azure.com/', 'api-version': '2019-08-01', ...(options.clientId ? { client_id: options.clientId } : {}) });
  let kept: { token: string; until: number } | undefined;
  return async (signal) => {
    if (kept && now() < kept.until) return { ok: true, token: kept.token };
    const answer = await request(options.fetch ?? fetch, `${options.endpoint}?${query}`, { headers: { 'X-IDENTITY-HEADER': options.header }, signal });
    if (!answer.ok) return { ok: false, reason: `no token of the managed identity: ${answer.reason}` };
    const { access_token: token, expires_on: expiresOn } = jsonObject(answer.body);
    if (typeof token !== 'string' || !token) return { ok: false, reason: 'the managed identity endpoint answered without a token' };
    // Five minutes early; without a readable time, the token is used once.
    kept = { token, until: (Number(expiresOn) || 0) * 1000 - 5 * 60_000 };
    return { ok: true, token };
  };
}

export interface AcsOptions {
  /** The resource's endpoint, e.g. `https://example.communication.azure.com`. */
  endpoint: string;
  /** The sender: for e-mails an address of a verified domain, for SMS a number of the resource. */
  from: string;
  token: (signal: AbortSignal) => Promise<Token>;
  fetch?: typeof fetch;
}

async function post(options: AcsOptions, path: string, body: unknown, signal: AbortSignal): Promise<{ ok: true; body: string } | { ok: false; reason: string }> {
  const token = await options.token(signal);
  if (!token.ok) return token;
  return request(options.fetch ?? fetch, `${options.endpoint}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
}

/** https://learn.microsoft.com/rest/api/communication/email/email/send: 202 once Azure has queued the e-mail. */
export function acsMail(options: AcsOptions): Send<Mail> {
  return async (mail, signal) => {
    const answer = await post(
      options,
      '/emails:send?api-version=2025-09-01',
      {
        senderAddress: options.from,
        recipients: { to: [{ address: mail.to }] },
        content: { subject: mail.subject, plainText: mail.text, html: mail.html },
        // Tracking would send the links, which sign in and reset passwords, through Azure's servers.
        userEngagementTrackingDisabled: true,
      },
      signal,
    );
    return answer.ok ? { ok: true } : answer;
  };
}

/** https://learn.microsoft.com/rest/api/communication/sms/sms/send: 202, with the outcome for each number in the body. */
export function acsSms(options: AcsOptions): Send<Sms> {
  return async (sms, signal): Promise<SendResult> => {
    const answer = await post(options, '/sms?api-version=2026-01-23', { from: options.from, smsRecipients: [{ to: sms.to }], message: sms.text }, signal);
    if (!answer.ok) return answer;
    const { value } = jsonObject(answer.body);
    const outcome = (Array.isArray(value) ? value[0] : undefined) as { successful?: unknown; httpStatusCode?: unknown; errorMessage?: unknown } | undefined;
    return outcome?.successful === true ? { ok: true } : { ok: false, reason: `Azure did not accept the SMS (${outcome?.httpStatusCode ?? 'no outcome'}): ${outcome?.errorMessage ?? ''}` };
  };
}
