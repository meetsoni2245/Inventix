import assert from 'node:assert/strict';
import type { NextFunction, Request, Response } from 'express';
import { describe, it } from 'node:test';
import { createPostgresReturnsRouter } from './postgres-routes';
import type { PostgresReturnsService } from './postgres';

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: Request, res: Response, next: NextFunction) => unknown }> } };
type TestResponse = Response & { statusCode: number; body: unknown };
function response(): TestResponse {
  const result = { statusCode: 200, body: undefined as unknown } as TestResponse;
  Object.defineProperty(result, 'status', { value: (code: number) => { result.statusCode = code; return result; } });
  Object.defineProperty(result, 'json', { value: (body: unknown) => { result.body = body; return result; } });
  return result;
}
function getHandler(router: ReturnType<typeof createPostgresReturnsRouter>, method: string, path: string) {
  const layer = (router as unknown as { stack: Layer[] }).stack.find((item) => item.route?.path === path && item.route.methods[method]);
  assert.ok(layer?.route?.stack[0]?.handle);
  return layer.route.stack[0].handle;
}
function request(role: 'Owner' | 'Manager' | 'Staff'): Request {
  return { params: { id: 'return-a' }, body: { status: 'approved' }, organization: { organizationId: 'org-a', userId: 'user-a', role } } as unknown as Request;
}

describe('PostgreSQL returns routes', () => {
  it('blocks staff from changing a return before calling the service', async () => {
    let called = false;
    const service = {
      list: async () => [], listByProductId: async () => [], findById: async () => undefined,
      create: async () => [], update: async () => { called = true; return {}; }, remove: async () => ({}),
    } as unknown as PostgresReturnsService;
    const handler = getHandler(createPostgresReturnsRouter(service), 'patch', '/:id');
    const res = response();
    await handler(request('Staff'), res, (error) => { throw error; });
    assert.equal(res.statusCode, 403);
    assert.equal(called, false);
  });

  it('passes the trusted tenant to an authorized manager update', async () => {
    let tenantId = '';
    const service = {
      list: async () => [], listByProductId: async () => [], findById: async () => undefined,
      create: async () => [], update: async (organizationId: string) => { tenantId = organizationId; return { id: 'return-a' }; }, remove: async () => ({}),
    } as unknown as PostgresReturnsService;
    const handler = getHandler(createPostgresReturnsRouter(service), 'patch', '/:id');
    const res = response();
    await handler(request('Manager'), res, (error) => { throw error; });
    assert.equal(res.statusCode, 200);
    assert.equal(tenantId, 'org-a');
  });
});
