import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express, { Router } from 'express';
import jwt from 'jsonwebtoken';
import { after, before, describe, it } from 'node:test';
import { createAuthenticate } from './authentication';
import {
  BUSINESS_ROUTER_MOUNTS,
  mountContainedBusinessRouters,
  type BusinessRouters,
} from './business-access';

const secret = 'isolated-business-access-test-secret-32';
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
let server: ReturnType<express.Express['listen']>;
let baseUrl: string;

const authenticate = createAuthenticate(async (id) => {
  if (id === 'disabled-account') {
    return {
      id,
      email: `${id}@example.test`,
      role: 'user',
      isActive: 0,
    };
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

function bearerToken(subject: string, roleClaim?: string): string {
  return jwt.sign({ sub: subject, role: roleClaim }, secret, { expiresIn: '5m' });
}

function createBusinessRouter(name: BusinessRouterName): Router {
  const operation = routeOperations[name];
  const child = Router();
  child[operation.method](operation.endpoint, (_req, res) => {
    executedBusinessHandlers.add(`${operation.method.toUpperCase()} ${name}`);
    res.status(200).json({ reached: true });
  });
  return child;
}

function buildTestApp(): express.Express {
  const app = express();
  app.use(express.json());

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
  mountContainedBusinessRouters(app, authenticate, businessRouters);

  app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));
  app.post('/api/auth/login', (_req, res) => res.status(200).json({ authenticated: true }));
  app.get('/api/users/me', authenticate, (_req, res) => res.status(200).json({ profile: true }));
  return app;
}

before(async () => {
  const app = buildTestApp();
  server = app.listen(0);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.once('listening', resolve);
  });
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

describe('business API containment boundary', () => {
  it('rejects unauthenticated reads and mutations before business handlers execute', async () => {
    for (const [name, path] of BUSINESS_ROUTER_MOUNTS) {
      const operation = routeOperations[name];
      const response = await fetch(`${baseUrl}${path}${operation.endpoint}`, {
        method: operation.method.toUpperCase(),
        headers: { 'Content-Type': 'application/json' },
        body: operation.method === 'get' ? undefined : JSON.stringify({ quantity: 1 }),
      });
      assert.equal(response.status, 401, `${operation.method} ${path}`);
    }
    assert.equal(executedBusinessHandlers.size, 0);
  });

  it('does not grant business access to user, staff, or global-admin roles', async () => {
    for (const subject of ['ordinary-user', 'staff-user', 'global-admin']) {
      const response = await fetch(`${baseUrl}/products/`, {
        headers: { Authorization: `Bearer ${bearerToken(subject)}` },
      });
      assert.equal(response.status, 503, subject);
      assert.deepEqual(await response.json(), {
        error: {
          message: 'Business access is unavailable until organization authorization is enabled',
        },
      });
    }
    assert.equal(executedBusinessHandlers.size, 0);
  });

  it('ignores forged organization headers and JWT role claims', async () => {
    for (const roleClaim of ['Owner', 'Manager', 'Staff', 'admin']) {
      const response = await fetch(`${baseUrl}/products/`, {
        headers: {
          Authorization: `Bearer ${bearerToken('ordinary-user', roleClaim)}`,
          'x-organization-id': 'forged-organization',
        },
      });
      assert.equal(response.status, 503, roleClaim);
    }
    assert.equal(executedBusinessHandlers.size, 0);
  });

  it('fails closed regardless of missing, removed, or suspended membership state', async () => {
    for (const organizationId of [
      undefined,
      'organization-with-no-membership',
      'organization-with-removed-membership',
      'suspended-organization',
    ]) {
      const headers = new Headers({
        Authorization: `Bearer ${bearerToken('ordinary-user')}`,
      });
      if (organizationId) {
        headers.set('x-organization-id', organizationId);
      }
      const response = await fetch(`${baseUrl}/inventory/`, { headers });
      assert.equal(response.status, 503);
    }
    assert.equal(executedBusinessHandlers.size, 0);
  });

  it('rejects disabled accounts before business handlers execute', async () => {
    const response = await fetch(`${baseUrl}/products/`, {
      headers: { Authorization: `Bearer ${bearerToken('disabled-account')}` },
    });
    assert.equal(response.status, 401);
    assert.equal(executedBusinessHandlers.size, 0);
  });

  it('preserves public health and login paths and the authenticated self-profile path', async () => {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);

    const login = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST' });
    assert.equal(login.status, 200);

    const profile = await fetch(`${baseUrl}/api/users/me`, {
      headers: { Authorization: `Bearer ${bearerToken('ordinary-user')}` },
    });
    assert.equal(profile.status, 200);
  });
});
