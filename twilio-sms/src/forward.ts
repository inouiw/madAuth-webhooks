// madAuth calls one URL. This receiver sends the SMS codes, and passes every other call on to the receiver that sends
// the e-mails: unchanged and with its signature, which that receiver checks like a call from madAuth itself.
import type { RawCall, Reply } from './receiver.js';

const PASSED_ON = ['content-type', 'webhook-id', 'webhook-timestamp', 'webhook-signature'];

/** Passes a call on to `url` and answers what the receiver there answers, e.g. `{"allow":false}` to the sign-up check. */
export function forwardTo(url: string, fetchImpl: typeof fetch = fetch) {
  return async ({ headers, body }: RawCall, signal: AbortSignal): Promise<Reply> => {
    const passedOn = Object.fromEntries(PASSED_ON.flatMap((name) => (typeof headers[name] === 'string' ? [[name, headers[name]]] : [])));
    const answer = await fetchImpl(url, { method: 'POST', headers: passedOn, body, signal, redirect: 'error' })
      .then(async (response): Promise<Reply> => ({ status: response.status, body: (await response.text()) || undefined }))
      .catch((e: Error) => e);
    if (!(answer instanceof Error)) return answer;
    // Not 2xx: a message must not count as sent, nor a sign-up as allowed.
    console.error(`OTHER_CALLS_URL (${new URL(url).host}) did not answer: ${answer.message}`);
    return { status: 502 };
  };
}
