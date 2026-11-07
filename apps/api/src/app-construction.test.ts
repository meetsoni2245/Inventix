import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { after, before, describe, it } from 'node:test';
import { createApp } from './app-factory';
import { createAuthenticate } from './middleware/authentication';
import { BUSINESS_ROUTER_MOUNTS, type BusinessRouters } from './middleware/business-access';
import { createApiRouter } from './routes/create-router';

const secret = 'isolated-app-construction-secret-32';
type BusinessRouterName = keyof BusinessRouters;

const routeOperations = {
  inventory: { method: 'get', endpoint: '/' },
  products: { method: 'get', endpoint: '/' },
  sales: { method: 'post', endpoint: '/' },
  stockEvents: { method: 'post', endpoint: '/' },
  suppliers: { method: 'patch', endpoint: '/synthetic-id' },
  purchaseOrders: { method: 'post', endpoint: '/synthetic-id/receive' },
  returns: { method: 'delete', endpoint: '/synthetic-id' },
  forecasts: { method: 'post', endpoint: '/' },
  replenishments: { method: 'patch', endpoint: '/synthetic-id' },
  ai: { method: 'post', endpoint: '/forecast/synthetic-id' },
} as const;

const executedBusinessHandlers = new Set<string>();
let server: ReturnType<ReturnType<typeof createApp>['listen']>;
let baseUrl: string;

const authenticate = createAuthenticate(async (id) => {
  if (id === 'disabled-account') {
    return { id, email: `${id}@example.test`, role: 'user', isActive: 0 };
  }
  if (!['ordinary-user', 'staff-user', 'global-admin'].includes(id)) {
    return undefined;
  }
  return {
    id,
    email: `${id}@example.test`,
    role: id === 'global-admin' ? 'admin' : id === 'staff-user' ? 'staff' : 'user',
    isActive: 1,
  };
}, secret);

function token(subject: string, role?: string): string {
  return jwt.sign({ sub: subject, role }, secret, { expiresIn: '5m' });
}

function createBusinessRouter(name: BusinessRouterName): Router {
  const operation = routeOperations[name];
  const router = Router();
  router[operation.method](operation.endpoint, (_req, res) => {
    executedBusinessHandlers.add(`${operation.method.toUpperCase()} ${name}`);
    res.status(200).json({ reached: true });
  });
  return router;
}

function createStubRouter(
  routes: Array<{ method: 'get' | 'post' | 'patch' | 'delete'; path: string; key: string }>
): Router {
  const router = Router();
  for (const route of routes) {
    router[route.method](route.path, (_req, res) => {
      res.status(200).json({ route: route.key });
    });
  }
  return router;
}

function createTestApp() {
  const businessRouters: BusinessRouters = {
    inventory: createBusinessRouter('inventory'),
    products: createBusinessRouter('products'),
    sales: createBusinessRouter('sales'),
    stockEvents: createBusinessRouter('stockEvents'),
    suppliers: createBusinessRouter('suppliers'),
    purchaseOrders: createBusinessRouter('purchaseOrders'),
    returns: createBusinessRouter('returns'),
    forecasts: createBusinessRouter('forecasts'),
    replenishments: createBusinessRouter('replenishments'),
    ai: createBusinessRouter('ai'),
  };
  const apiRouter = createApiRouter({
    authenticate,
    businessRouters,
    authRouter: createStubRouter([
      { method: 'post', path: '/register', key: 'register' },
      { method: 'post', path: '/login', key: 'login' },
    ]),
    usersRouter: createStubRouter([
      { method: 'get', path: '/me', key: 'current-user' },
      { method: 'patch', path: '/me', key: 'update-current-user' },
    ]),
  });

  return createApp({ apiRouter, corsOrigin: 'http://localhost' });
}

before(async () => {
  const app = createTestApp();
  server = app.listen(0);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.once('listening', resolve);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

describe('production Express construction and route registration', () => {
  it('rejects oversized JSON before routing with a clear 413 response', async () => {
    const response = await fetch(`${baseUrl}/api/does-not-exist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ padding: 'x'.repeat(1_100_000) }),
    });
    assert.equal(response.status, 413);
    assert.deepEqual(await response.json(), {
      error: { message: 'Request body exceeds the 1 MB limit' },
    });
  });

  it('denies unauthenticated business requests before any business handler executes', async () => {
    for (const [name, path] of BUSINESS_ROUTER_MOUNTS) {
      const operation = routeOperations[name];
      const response = await fetch(`${baseUrl}/api${path}${operation.endpoint}`, {
        method: operation.method.toUpperCase(),
        headers: { 'Content-Type': 'application/json' },
        body: operation.method === 'get' ? undefined : JSON.stringify({ synthetic: true }),
      });
      assert.equal(response.status, 401, `${operation.method.toUpperCase()} ${path}`);
    }
    assert.equal(executedBusinessHandlers.size, 0);
  });

  it('contains authenticated global roles despite forged organization and role claims', async () => {
    for (const subject of ['ordinary-user', 'staff-user', 'global-admin']) {
      for (const roleClaim of ['Owner', 'Manager', 'Staff', 'admin']) {
        const response = await fetch(`${baseUrl}/api/products/`, {
          headers: {
            Authorization: `Bearer ${token(subject, roleClaim)}`,
            'x-organization-id': 'forged-organization',
          },
        });
        assert.equal(response.status, 503);
        assert.deepEqual(await response.json(), {
          error: {
            message: 'Business access is unavailable until organization authorization is enabled',
          },
        });
      }
    }
    assert.equal(executedBusinessHandlers.size, 0);

    const guardedPurchaseOrders = await fetch(`${baseUrl}/api/purchase-orders`, {
      headers: {
        Authorization: `Bearer ${token('ordinary-user')}`,
        'x-organization-id': 'forged-organization',
      },
    });
    assert.equal(guardedPurchaseOrders.status, 503);
    assert.deepEqual(await guardedPurchaseOrders.json(), {
      error: {
        message: 'Business access is unavailable until organization authorization is enabled',
      },
    });
    assert.equal(executedBusinessHandlers.size, 0);
  });

  it('contains nested routes, unsupported methods, and unknown paths within business prefixes', async () => {
    const authHeader = { Authorization: `Bearer ${token('ordinary-user')}` };
    const nestedUnknown = await fetch(`${baseUrl}/api/products/nested/unknown`, {
      headers: authHeader,
    });
    assert.equal(nestedUnknown.status, 503);

    const unsupportedMethod = await fetch(`${baseUrl}/api/products/`, {
      method: 'PUT',
      headers: authHeader,
    });
    assert.equal(unsupportedMethod.status, 503);

    const corsPreflight = await fetch(`${baseUrl}/api/products/`, {
      method: 'OPTIONS',
      headers: {
        ...authHeader,
        Origin: 'http://localhost',
        'Access-Control-Request-Method': 'PUT',
      },
    });
    assert.equal(corsPreflight.status, 204);
    assert.equal(executedBusinessHandlers.size, 0);

    const neighboringPrefix = await fetch(`${baseUrl}/api/products-other`, {
      headers: authHeader,
    });
    assert.equal(neighboringPrefix.status, 404);
  });

  it('rejects disabled identities and preserves health, public auth, and authenticated user routes', async () => {
    const disabled = await fetch(`${baseUrl}/api/products/`, {
      headers: { Authorization: `Bearer ${token('disabled-account')}` },
    });
    assert.equal(disabled.status, 401);

    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);

    for (const path of ['/api/auth/register', '/api/auth/login']) {
      const response = await fetch(`${baseUrl}${path}`, { method: 'POST' });
      assert.equal(response.status, 200);
    }

    const currentUser = await fetch(`${baseUrl}/api/users/me`, {
      headers: { Authorization: `Bearer ${token('ordinary-user')}` },
    });
    assert.equal(currentUser.status, 200);

    const unauthenticatedUser = await fetch(`${baseUrl}/api/users/me`);
    assert.equal(unauthenticatedUser.status, 401);
  });

  it('sets security headers on responses', async () => {
    const response = await fetch(`${baseUrl}/health`);
    assert.equal(response.status, 200);

    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('x-powered-by'), null);
  });

  it('sets CORS headers on preflight responses', async () => {
    const response = await fetch(`${baseUrl}/api/products/`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost',
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'x-organization-id, authorization, content-type',
      },
    });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost');
    assert.equal(response.headers.get('access-control-allow-credentials'), null);
    assert.ok(response.headers.get('access-control-allow-headers')?.includes('x-organization-id'));
    assert.ok(response.headers.get('access-control-allow-headers')?.includes('authorization'));
    assert.ok(response.headers.get('access-control-allow-headers')?.includes('content-type'));
  });
});
