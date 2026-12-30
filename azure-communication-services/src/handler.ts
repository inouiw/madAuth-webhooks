import type { HttpRequest, HttpResponseInit, InvocationContext } from '@azure/functions';
import type { Receiver } from './receiver.js';

/** The receiver as an HTTP function; with a problem in the settings, every call is refused with 500 and the log says why. */
export function createHandler(config: { receiver: Receiver } | { problem: string }) {
  return async (request: HttpRequest, context: Pick<InvocationContext, 'error' | 'warn'>): Promise<HttpResponseInit> => {
    // The context's log belongs to this invocation; console's would not.
    const log = { error: (...args: unknown[]) => context.error(...args), warn: (...args: unknown[]) => context.warn(...args) };
    if ('problem' in config) {
      log.error(config.problem);
      return { status: 500 };
    }
    // The raw body exactly as it arrived: re-serialized JSON would not match the signature.
    return config.receiver({ headers: Object.fromEntries(request.headers.entries()), body: await request.text() }, log);
  };
}
