import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { createPostgresInventoryRouter } from './postgres-routes';
import type { PostgresInventoryService } from './postgres';

const inventory = {
  id: '00000000-0000-0000-0000-000000000001',
  organizationId: '00000000-0000-0000-0000-000000000010',
  productId: '00000000-0000-0000-0000-000000000011',
  locationId: null,
  quantity: 10,
  reservedQuantity: 2,
  reorderLevel: 3,
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};

function serviceFor(calls: string[], item: typeof inventory | null = inventory): PostgresInventoryService {
  return {
    findAll: async (organizationId) => { calls.push(`findAll:${organizationId}`); return item ? [item] : []; },
    findById: async (organizationId, id) => { calls.push(`findById:${organizationId}:${id}`); return item ?? undefined; },
    findByProductId: async (organizationId, productId) => { calls.push(`findByProductId:${organizationId}:${productId}`); return item ?? undefined; },
    create: async (organizationId) => { calls.push(`create:${organizationId}`); return inventory; },
    update: async (organizationId, id) => { calls.push(`update:${organizationId}:${id}`); return inventory; },
    remove: async (organizationId, id) => { calls.push(`remove:${organizationId}:${id}`); return inventory; },
  };
}

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: Request, res: Response, next: NextFunction) => unknown }> } };
type TestResponse = Response & { statusCode: number; body: unknown };

function routeHandler(router: ReturnType<typeof createPostgresInventoryRouter>, method: string, path: string) {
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

function request(role: 'Owner' | 'Manager' | 'Staff', body: unknown = {}): Request {
  return {
    organization: {
      organizationId: '00000000-0000-0000-0000-000000000010',
      userId: '00000000-0000-0000-0000-000000000020',
      role,
    },
    body,
    params: {
      id: inventory.id,
      productId: inventory.productId,
    },
  } as unknown as Request;
}

describe('PostgreSQL inventory routes', () => {
  it('lists inventory only through the verified organization context', async () => {
    const calls: string[] = [];
    const handler = routeHandler(createPostgresInventoryRouter(serviceFor(calls)), 'get', '/');
    const res = response();
    await handler(request('Staff'), res, (error) => { throw error; });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, [inventory]);
    assert.deepEqual(calls, ['findAll:00000000-0000-0000-0000-000000000010']);
  });

  it('supports product lookup and returns not found without leaking another tenant record', async () => {
    const calls: string[] = [];
    const handler = routeHandler(createPostgresInventoryRouter(serviceFor(calls, null)), 'get', '/product/:productId');
    const res = response();
    let forwarded: unknown;
    await handler(request('Staff'), res, (error) => { forwarded = error; });
    assert.equal((forwarded as { statusCode?: number }).statusCode, 404);
    assert.deepEqual(calls, ['findByProductId:00000000-0000-0000-0000-000000000010:00000000-0000-0000-0000-000000000011']);
  });

  it('rejects Staff mutations before the service is called', async () => {
    const calls: string[] = [];
    const handler = routeHandler(createPostgresInventoryRouter(serviceFor(calls)), 'patch', '/:id');
    const res = response();
    await handler(request('Staff', { quantity: 12 }), res, (error) => { throw error; });
    assert.equal(res.statusCode, 403);
    assert.deepEqual(calls, []);
  });

  it('rejects reserved quantity greater than quantity before mutation', async () => {
    const calls: string[] = [];
    const handler = routeHandler(createPostgresInventoryRouter(serviceFor(calls)), 'patch', '/:id');
    const res = response();
    let forwarded: unknown;
    await handler(request('Manager', { quantity: 2, reservedQuantity: 3 }), res, (error) => { forwarded = error; });
    assert.ok(forwarded);
    assert.deepEqual(calls, []);
  });

  it('passes organization context to authorized quantity updates', async () => {
    const calls: string[] = [];
    const handler = routeHandler(createPostgresInventoryRouter(serviceFor(calls)), 'patch', '/:id');
    const res = response();
    await handler(request('Manager', { quantity: 12, reservedQuantity: 2, reorderLevel: 3 }), res, (error) => { throw error; });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(calls, ['update:00000000-0000-0000-0000-000000000010:00000000-0000-0000-0000-000000000001']);
  });
});
