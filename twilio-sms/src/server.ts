// The receiver as a small Node.js HTTP server. The Node receivers of madAuth-webhooks share this file as identical
// copies (scripts/sync-shared.mjs there).
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Receiver, Reply } from './receiver.js';

/** Far more than madAuth sends (4096 bytes a call): anyone can call, and the body is read before its signature is checked. */
const MAX_BODY_BYTES = 64 * 1024;

/** The raw body, or the status that answers a request without a usable one. */
function readBody(req: IncomingMessage): Promise<{ body: string } | { status: 400 | 413 }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) resolve({ status: 413 });
      else chunks.push(chunk);
    });
    req.on('end', () => resolve({ body: Buffer.concat(chunks).toString('utf8') }));
    req.on('error', () => resolve({ status: 400 }));
  });
}

/** Answers POST on every path, so WEBHOOK_URL can have any. */
export function createHttpServer(receive: Receiver): Server {
  return createServer(async (req, res) => {
    if (req.method !== 'POST') return void res.writeHead(405, { Allow: 'POST' }).end();
    const read = await readBody(req);
    // The rest of a body that is too long is not read: the connection ends with the answer.
    if ('status' in read) return void res.writeHead(read.status, { Connection: 'close' }).end(() => req.destroy());
    // Nothing here should fail in this way; if it does, the call is refused and the server goes on.
    const reply = await receive({ headers: req.headers, body: read.body }).catch((e: unknown): Reply => {
      console.error(e);
      return { status: 500 };
    });
    res.writeHead(reply.status, reply.body ? { 'Content-Type': 'application/json' } : {}).end(reply.body);
  });
}

/** Starts the server on PORT (default 8080), or says what is wrong with the settings and ends the process. */
export function start(config: { receiver: Receiver; sends: string } | { problem: string }, env: Record<string, string | undefined>): void {
  const port = Number(env.PORT || 8080);
  if ('problem' in config || !Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('problem' in config ? config.problem : `PORT must be a port number, but is "${env.PORT}".`);
    process.exit(1);
  }
  const server = createHttpServer(config.receiver);
  server.on('error', (e) => {
    console.error(`Could not listen on port ${port}: ${e.message}`);
    process.exit(1);
  });
  // A container is stopped with SIGTERM: answer the calls under way first.
  process.once('SIGTERM', () => server.close(() => process.exit(0)));
  server.listen(port, () => console.log(`madAuth webhook receiver listening on port ${port}: ${config.sends}.`));
}
