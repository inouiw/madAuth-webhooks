import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RawCall, Reply } from './receiver.js';
import { createHttpServer } from './server.js';

const servers: ReturnType<typeof createHttpServer>[] = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));

async function serve(receive: (call: RawCall) => Promise<Reply>): Promise<string> {
  const server = createHttpServer(receive);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/webhook`;
}

describe('the HTTP server', () => {
  it('hands over the raw body and the headers, and answers the status and the JSON', async () => {
    const receive = vi.fn(async (_call: RawCall): Promise<Reply> => ({ status: 200, body: '{"allow":false}' }));
    const response = await fetch(await serve(receive), { method: 'POST', headers: { 'webhook-id': 'msg_1' }, body: '{ "name":  "Zoë" }' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ allow: false });
    expect(receive.mock.calls[0]![0]).toMatchObject({ body: '{ "name":  "Zoë" }', headers: { 'webhook-id': 'msg_1' } });
  });

  it('refuses other methods and a body no madAuth call has, without handing it over', async () => {
    const receive = vi.fn(async (): Promise<Reply> => ({ status: 200 }));
    const url = await serve(receive);

    expect((await fetch(url)).status).toBe(405);
    expect((await fetch(url, { method: 'POST', body: 'x'.repeat(65 * 1024) })).status).toBe(413);
    expect(receive).not.toHaveBeenCalled();
  });

  it('answers 500 and goes on when a call fails unexpectedly', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const url = await serve(async () => Promise.reject(new Error('unexpected')));

    expect((await fetch(url, { method: 'POST', body: '{}' })).status).toBe(500);
    expect((await fetch(url, { method: 'POST', body: '{}' })).status).toBe(500);
  });
});
