import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Request, Response, NextFunction } from 'express';
import type { OrganizationRequest } from '../../middleware/organization-context';
import { createPostgresProductRouter } from './postgres-routes';
import type { PostgresProductService } from './postgres';

const product = {
  id: 'product-a', organizationId: 'org-a', name: 'Coffee', sku: 'COFFEE-1',
  description: null, category: 'Drinks', barcode: null, unitPriceInCents: 250,
  createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
};

function serviceFor(calls: string[]): PostgresProductService {
  return {
    findAll: async (organizationId) => { calls.push(`findAll:${organizationId}`); return [product]; },
    findById: async () => product,
    findBySku: async () => product,
    findByBarcode: async () => product,
    create: async () => product,
    update: async () => product,
    remove: async () => product,
  };
}

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: Request, res: Response, next: NextFunction) => unknown }> } };
type TestResponse = Response & { statusCode: number; body: unknown };

function routeHandler(router: ReturnType<typeof createPostgresProductRouter>, method: string, path: string) {
  const layer = (router as unknown as { stack: Layer[] }).stack.find(
    (entry) => entry.route?.path === path && entry.route.methods[method]
  );
  assert.ok(layer?.route?.stack[0]?.handle);
  return layer.route.stack[0].handle;
}

function response(): TestResponse {
  const result = { statusCode: 200, body: undefined as unknown } as TestResponse;
  Object.defineProperty(result, 'status', { value: (code: number) => { result.statusCode = code; return result; } });
  Object.defineProperty(result, 'json', { value: (body: unknown) => { result.body = body; return result; } });
  return result;
}

function request(role: 'Owner' | 'Manager' | 'Staff'): Request {
  return { organization: { organizationId: 'org-a', userId: 'user-a', role }, body: {} } as unknown as Request;
}

describe('PostgreSQL product routes', () => {
  it('propagates the verified organization to product reads', async () => {
    const calls: string[] = [];
    const handler = routeHandler(createPostgresProductRouter(serviceFor(calls)), 'get', '/');
    const res = response();
    await handler(request('Owner'), res, (error) => { throw error; });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, [product]);
    assert.deepEqual(calls, ['findAll:org-a']);
  });

  it('rejects Staff product mutations before calling the service', async () => {
    const calls: string[] = [];
    const handler = routeHandler(createPostgresProductRouter(serviceFor(calls)), 'post', '/');
    const res = response();
    await handler(request('Staff'), res, (error) => { throw error; });
    assert.equal(res.statusCode, 403);
    assert.deepEqual(calls, []);
  });
});
