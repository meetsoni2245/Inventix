import assert from 'node:assert/strict';
import type { NextFunction, Request, Response } from 'express';
import { describe, it } from 'node:test';
import { createPostgresSalesRouter } from './postgres-routes';
import type { PostgresSalesService } from './postgres';

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: Request, res: Response, next: NextFunction) => unknown }> } };
type TestResponse = Response & { statusCode: number; body: unknown };
const productId = '00000000-0000-4000-8000-000000000011';

function response(): TestResponse {
  const result = { statusCode: 200, body: undefined as unknown } as TestResponse;
  Object.defineProperty(result, 'status', { value: (code: number) => { result.statusCode = code; return result; } });
  Object.defineProperty(result, 'json', { value: (body: unknown) => { result.body = body; return result; } });
  return result;
}

function getHandler(router: ReturnType<typeof createPostgresSalesRouter>, method: string, path: string) {
  const layer = (router as unknown as { stack: Layer[] }).stack.find((item) => item.route?.path === path && item.route.methods[method]);
  assert.ok(layer?.route?.stack[0]?.handle);
  return layer.route.stack[0].handle;
}

function request(body: unknown, key?: string): Request {
  return {
    body, params: {},
    get: (name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined,
    organization: { organizationId: 'org-a', userId: 'user-a', role: 'Owner' },
  } as unknown as Request;
}

describe('PostgreSQL sales routes', () => {
  it('passes validated checkout data and verified organization to the transaction service', async () => {
    const calls: unknown[] = [];
    const receipt = { transaction: { id: 'tx-a' }, items: [] };
    const service = {
      list: async () => [], findById: async () => undefined, listByProductId: async () => [], findTransactionById: async () => undefined,
      checkout: async (organizationId: string, input: unknown, idempotencyKey?: string) => { calls.push({ organizationId, input, idempotencyKey }); return receipt; },
    } as unknown as PostgresSalesService;
    const handler = getHandler(createPostgresSalesRouter(service), 'post', '/checkout');
    const res = response();
    await handler(request({ items: [{ productId, quantity: 2 }], soldAt: '2030-01-01T00:00:00.000Z' }, 'checkout-key-1'), res, (error) => { throw error; });
    assert.equal(res.statusCode, 201);
    assert.deepEqual(res.body, receipt);
    assert.deepEqual(calls, [{ organizationId: 'org-a', input: { items: [{ productId, quantity: 2 }], soldAt: '2030-01-01T00:00:00.000Z' }, idempotencyKey: 'checkout-key-1' }]);
  });

  it('rejects malformed checkout input before the service can change stock', async () => {
    let called = false;
    const service = {
      list: async () => [], findById: async () => undefined, listByProductId: async () => [], findTransactionById: async () => undefined,
      checkout: async () => { called = true; return {}; },
    } as unknown as PostgresSalesService;
    const handler = getHandler(createPostgresSalesRouter(service), 'post', '/checkout');
    const res = response();
    let forwarded: unknown;
    await handler(request({ items: [{ productId: 'bad-id', quantity: 0 }] }), res, (error) => { forwarded = error; });
    assert.ok(forwarded);
    assert.equal(called, false);
  });
});
