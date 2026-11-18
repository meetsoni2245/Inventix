import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type Database from 'better-sqlite3';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { randomUUID } from 'node:crypto';
import { before, beforeEach, after, describe, it } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';

const migrationFiles = [
  '0000_soft_sabra.sql',
  '0001_organization_membership_foundation.sql',
  '0002_account_eligibility.sql',
  '0003_tenant_products.sql',
  '0004_tenant_product_sku_index.sql',
  '0005_tenant_suppliers.sql',
];
const migrationsDirectory = path.resolve(__dirname, '../../../drizzle');

let database: Database.Database;
let aiRouter: unknown;
let authenticate: RequestHandler;
let errorHandler: ErrorRequestHandler;
let envModule: { JWT_SECRET: string; AI_SERVICE_URL: string };
let originalFetch: typeof globalThis.fetch;
let aiCallCount = 0;
let lastAiForecastPayload: Record<string, unknown> | undefined;

let server: ReturnType<typeof createServer> | undefined;
let port: number | undefined;

function applyMigrationsIfNeeded(): void {
  const productsTable = database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'products'")
    .get();
  if (productsTable) {
    return;
  }

  for (const filename of migrationFiles) {
    const migration = readFileSync(path.join(migrationsDirectory, filename), 'utf8');
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.trim()) {
        database.exec(statement);
      }
    }
  }
}

function createUser(id: string, email = `${id}@example.test`, role = 'user', isActive = 1): void {
  database
    .prepare(
      `INSERT INTO users (id, name, email, password_hash, role, is_active)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(id, id, email, 'synthetic-hash', role, isActive);
}

function createOrganization(id: string, name = `Org ${id}`, status = 'active'): void {
  database.prepare('INSERT INTO organizations (id, name, status) VALUES (?, ?, ?)').run(id, name, status);
}

function createMembership(id: string, organizationId: string, userId: string, role = 'Owner', status = 'active'): void {
  const endedAt = status === 'removed' ? '2026-01-01' : null;
  database
    .prepare(
      `INSERT INTO organization_memberships
       (id, organization_id, user_id, role, status, ended_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(id, organizationId, userId, role, status, endedAt);
}

function createProduct(organizationId: string): string {
  const id = randomUUID();
  database
    .prepare(
      `INSERT INTO products (id, organization_id, name, sku, unit_price_in_cents)
       VALUES (?, ?, ?, ?, 250)`
    )
    .run(id, organizationId, `Product ${id}`, `SKU-${id}`);
  database
    .prepare(
      `INSERT INTO inventory (id, product_id, quantity, reserved_quantity, reorder_level)
       VALUES (?, ?, 100, 0, 10)`
    )
    .run(randomUUID(), id);
  // Add some sales data for forecasting
  for (let i = 0; i < 5; i++) {
    database.prepare(
      `INSERT INTO sales (id, product_id, quantity, unit_price_in_cents, total_price_in_cents, sold_at)
       VALUES (?, ?, 2, 250, 500, datetime('now', '-' || ? || ' days'))`
    ).run(randomUUID(), id, (5 - i).toString());
  }
  return id;
}

function tokenFor(userId: string): string {
  return jwt.sign(
    { sub: userId, role: 'user', email: `${userId}@example.test` },
    envModule.JWT_SECRET,
    { expiresIn: '8h' }
  );
}

async function request(
  method: string,
  pathname: string,
  body: unknown,
  token: string | undefined,
  organizationId: string | undefined,
  extraHeaders: Record<string, string> = {}
): Promise<{ status: number; body: unknown; headers: Record<string, string> }> {
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (organizationId !== undefined) {
    headers['x-organization-id'] = organizationId;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  Object.assign(headers, extraHeaders);

  const baseUrl = `http://127.0.0.1:${port}`;
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    responseHeaders[key.toLowerCase()] = value;
  });
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: { message: text } };
    }
  }
  return { status: response.status, body: data, headers: responseHeaders };
}

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = ':memory:';
  process.env.AI_SERVICE_URL = 'http://localhost:8000';
  process.env.JWT_SECRET = 'integration-user-signing-secret-at-least-32-bytes';
  process.env.AI_SERVICE_JWT_SECRET = 'integration-ai-service-secret-at-least-32-bytes';

  ({ sqlite: database } = await import('../../db'));
  ({ default: aiRouter } = await import('./routes'));
  ({ authenticate } = await import('../../middleware/auth'));
  ({ errorHandler } = await import('../../middleware/error-handler'));
  ({ env: envModule } = await import('../../config/env'));
  applyMigrationsIfNeeded();

  const app = express();
  app.set('trust proxy', 1); // Same as production
  app.use(express.json());

  // Mock only calls made by the API to FastAPI, not this test's HTTP client.
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const value = String(url);
      if (!value.startsWith(envModule.AI_SERVICE_URL)) {
        return originalFetch(url, init);
      }
      aiCallCount += 1;
      const headers = new Headers(init?.headers);
      const serviceJwt = headers.get('Authorization')?.replace(/^Bearer /, '');
      assert.ok(serviceJwt, 'Express must attach a service JWT');
      const serviceClaims = jwt.verify(serviceJwt, process.env.AI_SERVICE_JWT_SECRET!, {
        algorithms: ['HS256'], issuer: 'inventix-api', audience: 'inventix-ai-service',
      }) as jwt.JwtPayload;
      assert.equal(serviceClaims.sub, 'inventix-api');
      assert.equal(serviceClaims.organization_id, headers.get('X-Organization-ID'));
      if (value.includes('/forecast')) {
        lastAiForecastPayload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ forecast: [1, 2, 3], evaluation: { mae: 0.5 } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (value.includes('/stockout')) {
        return new Response(JSON.stringify({ probability: 0.1, daysUntilStockout: 30 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (value.includes('/replenishment')) {
        return new Response(JSON.stringify({ recommendedQuantity: 50, reasoning: 'test' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

  // Apply authentication middleware
  app.use(authenticate);
  // Mount AI routes
  app.use('/api/ai', aiRouter as RequestHandler);
  // Error handler
  app.use(errorHandler);

  server = createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const address = server!.address() as AddressInfo;
  port = address.port;
});

after(() => {
  globalThis.fetch = originalFetch;
  server?.close();
  database?.close();
});

describe('AI routes integration tests', () => {
  let organizationA: string;
  let userA: string;
  let productA: string;

  beforeEach(async () => {
    aiCallCount = 0;
    lastAiForecastPayload = undefined;
    organizationA = randomUUID();
    userA = randomUUID();
    createOrganization(organizationA, 'Org A');
    createUser(userA, `${userA}@example.test`, 'user', 1);
    createMembership(randomUUID(), organizationA, userA, 'Owner');
    productA = createProduct(organizationA);
  });

  it('allows requests up to rate limit', async () => {
    const token = tokenFor(userA);
    for (let i = 0; i < 30; i++) {
      const res = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, token, organizationA);
      assert.equal(res.status, 200, `Request ${i + 1} should succeed`);
    }
  });

  it('preserves the legacy SQLite-backed Express missing-date policy payload', async () => {
    const token = tokenFor(userA);
    const res = await request(
      'POST',
      `/api/ai/forecast/${productA}`,
      { forecastHorizonDays: 7, missingDatePolicy: 'impute_zero' },
      token,
      organizationA
    );
    assert.equal(res.status, 200);
    assert.equal(lastAiForecastPayload?.missingDatePolicy, 'impute_zero');
    assert.equal(lastAiForecastPayload?.observationEvidence, undefined);
  });

  it('returns 429 when rate limit is exceeded', async () => {
    const token = tokenFor(userA);
    // Make 30 requests (limit)
    for (let i = 0; i < 30; i++) {
      const res = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, token, organizationA);
      assert.equal(res.status, 200, `Request ${i + 1} should succeed`);
    }
    // 31st request should be rate limited
    const res = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, token, organizationA);
    assert.equal(res.status, 429, '31st request should be rate limited');
    assert.ok(res.headers['retry-after'], 'Should have Retry-After header');
    assert.ok(res.body && typeof res.body === 'object' && 'error' in res.body);
    const error = (res.body as { error: { message: string } }).error;
    assert.ok(error.message.includes('Too many AI requests'));
  });

  it('does not let forged X-Forwarded-For values create separate authenticated-user budgets', async () => {
    const token = tokenFor(userA);
    const ip1Headers = { 'x-forwarded-for': '10.0.0.1' };
    const ip2Headers = { 'x-forwarded-for': '10.0.0.2' };

    // Exhaust the authenticated user's budget with one forged value.
    for (let i = 0; i < 30; i++) {
      const res = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, token, organizationA, ip1Headers);
      assert.equal(res.status, 200, `IP1 Request ${i + 1} should succeed`);
    }
    const ip1Limited = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, token, organizationA, ip1Headers);
    assert.equal(ip1Limited.status, 429, 'user should be rate limited');

    const ip2Limited = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, token, organizationA, ip2Headers);
    assert.equal(ip2Limited.status, 429, 'changing XFF must not bypass the user budget');
  });

  it('rejects requests without authentication', async () => {
    const res = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, undefined, organizationA);
    assert.equal(res.status, 401, 'Should reject unauthenticated requests');
    assert.equal(aiCallCount, 0, 'Unauthenticated requests must not reach the AI client');
  });

  it('rejects requests without organization context', async () => {
    const res = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, tokenFor(userA), undefined);
    assert.equal(res.status, 400, 'Should reject requests without organization context');
    assert.equal(aiCallCount, 0);
  });

  it('rejects requests with invalid organization', async () => {
    const res = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, tokenFor(userA), randomUUID());
    assert.equal(res.status, 404, 'Should reject invalid organization');
    assert.equal(aiCallCount, 0);
  });

  it('does not call the AI client for a user without active organization membership', async () => {
    const nonMemberId = randomUUID();
    createUser(nonMemberId);
    const res = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, tokenFor(nonMemberId), organizationA);
    assert.equal(res.status, 404);
    assert.equal(aiCallCount, 0);
  });

  it('rate limit is shared across all AI endpoints (forecast, stockout, replenishment)', async () => {
    const token = tokenFor(userA);
    // Make 10 requests to each endpoint = 30 total
    for (let i = 0; i < 10; i++) {
      await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, token, organizationA);
      await request('POST', `/api/ai/stockout/${productA}`, { baselineWindowDays: 14 }, token, organizationA);
      await request('POST', `/api/ai/replenishment/${productA}`, { planningHorizonDays: 7 }, token, organizationA);
    }
    // 31st request (any endpoint) should be limited
    const res = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, token, organizationA);
    assert.equal(res.status, 429, 'Should be rate limited across all AI endpoints');
  });

  it('accepts forged X-Forwarded-For without using it as an AI identity key', async () => {
    const token = tokenFor(userA);
    // Send invalid IP in X-Forwarded-For
    const res = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, token, organizationA, {
      'x-forwarded-for': 'not-an-ip',
    });
    assert.equal(res.status, 200);
  });

  it('does not depend on the first X-Forwarded-For entry', async () => {
    const token = tokenFor(userA);
    const res = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, token, organizationA, {
      'x-forwarded-for': '10.0.0.5, 10.0.0.6, 10.0.0.7',
    });
    assert.equal(res.status, 200, 'Should accept request with multiple IPs in X-Forwarded-For');

    // A different first entry remains an ordinary authenticated request.
    const res2 = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, token, organizationA, {
      'x-forwarded-for': '10.0.0.5, 192.168.1.1',
    });
    assert.equal(res2.status, 200);
  });

  it('handles concurrent requests correctly', async () => {
    const token = tokenFor(userA);
    // Fire 30 concurrent requests
    const promises = [];
    for (let i = 0; i < 30; i++) {
      promises.push(request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, token, organizationA));
    }
    const results = await Promise.all(promises);
    const limited = results.filter(r => r.status === 429);
    assert.equal(limited.length, 0, 'All 30 concurrent requests should be allowed');

    // One more should be limited
    const res = await request('POST', `/api/ai/forecast/${productA}`, { forecastHorizonDays: 7 }, token, organizationA);
    assert.equal(res.status, 429, '31st request after concurrent burst should be limited');
  });
});
