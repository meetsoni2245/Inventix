import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Request, Response, NextFunction } from 'express';
import { createPostgresSupplierRouter } from './postgres-routes';
import type { PostgresSupplierService } from './postgres';

const supplier = {
  id: 'supplier-a', organizationId: 'org-a', name: 'Acme Foods', email: 'sales@acme.test',
  phone: null, address: 'Market Street', createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
};

function serviceFor(calls: string[]): PostgresSupplierService {
  return {
    findAll: async (organizationId) => { calls.push(`findAll:${organizationId}`); return [supplier]; },
    findById: async () => supplier,
    create: async () => supplier,
    update: async () => supplier,
    remove: async () => supplier,
  };
}

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: Request, res: Response, next: NextFunction) => unknown }> } };
type TestResponse = Response & { statusCode: number; body: unknown };

function routeHandler(router: ReturnType<typeof createPostgresSupplierRouter>, method: string, path: string) {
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

describe('PostgreSQL supplier routes', () => {
  it('propagates the verified organization to supplier reads', async () => {
    const calls: string[] = [];
    const handler = routeHandler(createPostgresSupplierRouter(serviceFor(calls)), 'get', '/');
    const res = response();
    await handler(request('Owner'), res, (error) => { throw error; });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, [supplier]);
    assert.deepEqual(calls, ['findAll:org-a']);
  });

  it('rejects Staff supplier mutations before calling the service', async () => {
    const calls: string[] = [];
    const handler = routeHandler(createPostgresSupplierRouter(serviceFor(calls)), 'post', '/');
    const res = response();
    await handler(request('Staff'), res, (error) => { throw error; });
    assert.equal(res.statusCode, 403);
    assert.deepEqual(calls, []);
  });
});
