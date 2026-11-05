import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, describe, it } from 'node:test';
import { Router } from 'express';
import { createApp } from './app-factory';

let server: ReturnType<typeof createServer> | undefined;

after(() => server?.close());

describe('trusted nginx proxy topology', () => {
  it('uses the address nginx appends, not a forged first X-Forwarded-For value', async () => {
    const router = Router();
    router.get('/ip', (req, res) => res.json({ ip: req.ip, ips: req.ips }));
    const app = createApp({ apiRouter: router, corsOrigin: 'http://localhost:5173' });
    server = createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    // nginx's $proxy_add_x_forwarded_for appends its connection peer (203.0.113.8)
    // to the forged header supplied by a client.
    const response = await fetch(`http://127.0.0.1:${port}/api/ip`, {
      headers: { 'X-Forwarded-For': '198.51.100.99, 203.0.113.8' },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ip: '203.0.113.8',
      ips: ['203.0.113.8'],
    });
  });
});
