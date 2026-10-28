import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import express, { Router } from 'express';
import jwt from 'jsonwebtoken';
import { after, before, describe, it } from 'node:test';
import { createApp } from './app-factory';
import { createAuthenticate } from './middleware/authentication';
import { createRequireOrganizationContext } from './middleware/organization-context';
import { createOrganizationOnboardingService } from './modules/organizations/onboarding';
import { createOrganizationOnboardingRouter } from './modules/organizations/onboarding-routes';
import { createSqliteTenantProductPersistence } from './modules/products/sqlite-tenant-persistence';
import {
  createRequireProductTenantSchema,
  createTenantProductRouter,
} from './modules/products/tenant-routes';
import { createApiRouter } from './routes/create-router';

const migrationsDirectory = path.resolve(__dirname, '../drizzle');
const priorMigrations = [
  '0000_soft_sabra.sql',
  '0001_organization_membership_foundation.sql',
  '0002_account_eligibility.sql',
];
const allMigrations = [...priorMigrations, '0003_tenant_products.sql'];
const jwtSecret = 'tenant-vertical-slice-test-secret-32';

function applyMigration(database: Database.Database, filename: string): void {
  const migration = readFileSync(path.join(migrationsDirectory, filename), 'utf8');
  for (const statement of migration.split('--> statement-breakpoint')) {
    if (statement.trim()) {
      database.exec(statement);
    }
  }
}

function applyMigrations(database: Database.Database, files = allMigrations): void {
  for (const filename of files) {
    applyMigration(database, filename);
  }
}

function addUser(
  database: Database.Database,
  id: string,
  role: 'user' | 'staff' | 'admin' = 'user',
  isActive = 1
): void {
  database
    .prepare(
      `INSERT INTO users (id, name, email, password_hash, role, is_active)
       VALUES (?, ?, ?, 'test-hash', ?, ?)`
    )
    .run(id, id, `${id}@example.test`, role, isActive);
}

function addMembership(
  database: Database.Database,
  organizationId: string,
  userId: string,
  role: 'Owner' | 'Manager' | 'Staff'
): void {
  database
    .prepare(
      `INSERT INTO organization_memberships (id, organization_id, user_id, role)
       VALUES (?, ?, ?, ?)`
    )
    .run(crypto.randomUUID(), organizationId, userId, role);
}

function count(database: Database.Database, table: string): number {
  if (!['organizations', 'organization_memberships', 'products'].includes(table)) {
    throw new Error('Unexpected test table');
  }
  return (database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number })
    .count;
}

describe('tenant vertical slice migration and persistence', () => {
  it('keeps product access unavailable until the tenant migration is applied', async () => {
    const database = new Database(':memory:');
    database.pragma('foreign_keys = ON');
    applyMigrations(database, priorMigrations);
    const app = express();
    app.get('/products', createRequireProductTenantSchema(database), (_req, res) =>
      res.status(200).end()
    );
    const server = app.listen(0);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.once('listening', resolve);
      });
      const address = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${address.port}/products`);
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), {
        error: { message: 'Product access is unavailable until the tenant migration is applied' },
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      database.close();
    }
  });

  it('preserves pre-existing products as unassigned and therefore outside tenant scope', () => {
    const database = new Database(':memory:');
    database.pragma('foreign_keys = ON');
    try {
      applyMigrations(database, priorMigrations);
      database
        .prepare(
          `INSERT INTO products
           (id, name, sku, unit_price_in_cents)
           VALUES ('legacy-product', 'Legacy sample', 'LEGACY-1', 100)`
        )
        .run();

      applyMigration(database, '0003_tenant_products.sql');

      const legacy = database
        .prepare('SELECT id, organization_id AS organizationId FROM products WHERE id = ?')
        .get('legacy-product') as { id: string; organizationId: string | null };
      assert.deepEqual(legacy, { id: 'legacy-product', organizationId: null });
      assert.equal(database.pragma('foreign_key_check').length, 0);
    } finally {
      database.close();
    }
  });

  it('creates organizations atomically with only the authenticated creator as initial Owner', () => {
    const database = new Database(':memory:');
    database.pragma('foreign_keys = ON');
    try {
      applyMigrations(database);
      addUser(database, 'creator', 'staff');
      const service = createOrganizationOnboardingService(database);

      const created = service.create('creator', {
        name: '  Demo Organization  ',
        userId: 'another-user',
        role: 'Owner',
        organizationId: 'forged-organization',
      });

      assert.equal(created.name, 'Demo Organization');
      assert.deepEqual(created.membership, {
        id: created.membership.id,
        userId: 'creator',
        role: 'Owner',
        status: 'active',
      });
      assert.equal(count(database, 'organizations'), 1);
      assert.equal(count(database, 'organization_memberships'), 1);
      assert.equal(
        (
          database
            .prepare(
              'SELECT action, outcome FROM organization_audit_events WHERE organization_id = ?'
            )
            .get(created.id) as { action: string; outcome: string }
        ).action,
        'organization.created'
      );

      database.exec(`
        CREATE TRIGGER reject_organization_audit
        BEFORE INSERT ON organization_audit_events
        BEGIN
          SELECT RAISE(ABORT, 'audit write rejected');
        END;
      `);
      assert.throws(
        () => service.create('creator', { name: 'Must Roll Back' }),
        /audit write rejected/
      );
      assert.equal(count(database, 'organizations'), 1);
      assert.equal(count(database, 'organization_memberships'), 1);
    } finally {
      database.close();
    }
  });
});

describe('organization-owned products over authenticated API routes', () => {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  let server: ReturnType<express.Express['listen']>;
  let baseUrl: string;

  function token(userId: string, claimedRole = 'user'): string {
    return jwt.sign({ sub: userId, role: claimedRole }, jwtSecret, { expiresIn: '5m' });
  }

  function authHeaders(userId: string, organizationId?: string, claimedRole?: string): Headers {
    const headers = new Headers({ Authorization: `Bearer ${token(userId, claimedRole)}` });
    if (organizationId) {
      headers.set('x-organization-id', organizationId);
    }
    return headers;
  }

  async function createOrganization(
    userId: string,
    name: string
  ): Promise<{
    id: string;
    membership: { userId: string; role: string };
  }> {
    const response = await fetch(`${baseUrl}/api/organizations`, {
      method: 'POST',
      headers: { ...Object.fromEntries(authHeaders(userId)), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    assert.equal(response.status, 201);
    return (await response.json()) as {
      id: string;
      membership: { userId: string; role: string };
    };
  }

  before(async () => {
    applyMigrations(database);
    addUser(database, 'owner-a', 'staff');
    addUser(database, 'owner-b');
    addUser(database, 'manager-a');
    addUser(database, 'staff-a', 'admin');
    addUser(database, 'inactive', 'user', 0);

    const authenticate = createAuthenticate(async (id) => {
      const row = database
        .prepare(`SELECT id, email, role, is_active AS isActive FROM users WHERE id = ?`)
        .get(id) as { id: string; email: string; role: string; isActive: number } | undefined;
      return row;
    }, jwtSecret);
    const businessRouters = {
      inventory: Router(),
      products: Router(),
      sales: Router(),
      stockEvents: Router(),
      suppliers: Router(),
      purchaseOrders: Router(),
      returns: Router(),
      forecasts: Router(),
      replenishments: Router(),
      ai: Router(),
    };
    const apiRouter = createApiRouter({
      authenticate,
      businessRouters,
      organizationRouter: createOrganizationOnboardingRouter(
        createOrganizationOnboardingService(database)
      ),
      tenantProductsRouter: createTenantProductRouter(
        createRequireOrganizationContext(database),
        createSqliteTenantProductPersistence(database),
        createRequireProductTenantSchema(database)
      ),
      authRouter: Router(),
      usersRouter: Router(),
    });
    server = createApp({ apiRouter, corsOrigin: 'http://localhost' }).listen(0);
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
    database.close();
  });

  it('enforces membership scope, DB-derived roles, and tenant ownership for product operations', async () => {
    const organizationA = await createOrganization('owner-a', 'Organization A');
    const organizationB = await createOrganization('owner-b', 'Organization B');
    assert.equal(organizationA.membership.userId, 'owner-a');
    assert.equal(organizationA.membership.role, 'Owner');
    addMembership(database, organizationA.id, 'manager-a', 'Manager');
    addMembership(database, organizationA.id, 'staff-a', 'Staff');

    const createA = await fetch(`${baseUrl}/api/products`, {
      method: 'POST',
      headers: {
        ...Object.fromEntries(authHeaders('owner-a', organizationA.id, 'admin')),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Organization A product',
        sku: 'A-001',
        barcode: 'A-BARCODE',
        unitPriceInCents: 500,
        organizationId: organizationB.id,
      }),
    });
    assert.equal(createA.status, 201);
    const productA = (await createA.json()) as { id: string; organizationId: string };
    assert.equal(productA.organizationId, organizationA.id);
    assert.equal(
      (
        database
          .prepare('SELECT organization_id AS organizationId FROM products WHERE id = ?')
          .get(productA.id) as { organizationId: string }
      ).organizationId,
      organizationA.id
    );

    const ownerBHeaders = authHeaders('owner-b', organizationB.id);
    const emptyB = await fetch(`${baseUrl}/api/products`, { headers: ownerBHeaders });
    assert.equal(emptyB.status, 200);
    assert.deepEqual(await emptyB.json(), []);

    for (const request of [
      fetch(`${baseUrl}/api/products/id/${productA.id}`, { headers: ownerBHeaders }),
      fetch(`${baseUrl}/api/products/sku/A-001`, { headers: ownerBHeaders }),
      fetch(`${baseUrl}/api/products/barcode/A-BARCODE`, { headers: ownerBHeaders }),
      fetch(`${baseUrl}/api/products/${productA.id}`, {
        method: 'PATCH',
        headers: { ...Object.fromEntries(ownerBHeaders), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'cross-tenant edit' }),
      }),
      fetch(`${baseUrl}/api/products/${productA.id}`, {
        method: 'DELETE',
        headers: ownerBHeaders,
      }),
    ]) {
      assert.equal((await request).status, 404);
    }

    const unchanged = await fetch(`${baseUrl}/api/products/id/${productA.id}`, {
      headers: authHeaders('owner-a', organizationA.id),
    });
    assert.equal(unchanged.status, 200);
    assert.equal(((await unchanged.json()) as { name: string }).name, 'Organization A product');

    const staffHeaders = authHeaders('staff-a', organizationA.id, 'Owner');
    const staffRead = await fetch(`${baseUrl}/api/products`, { headers: staffHeaders });
    assert.equal(staffRead.status, 200);
    const staffCreate = await fetch(`${baseUrl}/api/products`, {
      method: 'POST',
      headers: { ...Object.fromEntries(staffHeaders), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Staff attempt', sku: 'STAFF-1', unitPriceInCents: 1 }),
    });
    assert.equal(staffCreate.status, 403);
    const staffEdit = await fetch(`${baseUrl}/api/products/${productA.id}`, {
      method: 'PATCH',
      headers: { ...Object.fromEntries(staffHeaders), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Staff attempt' }),
    });
    assert.equal(staffEdit.status, 403);

    const managerCreate = await fetch(`${baseUrl}/api/products`, {
      method: 'POST',
      headers: {
        ...Object.fromEntries(authHeaders('manager-a', organizationA.id)),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Manager product', sku: 'M-001', unitPriceInCents: 150 }),
    });
    assert.equal(managerCreate.status, 201);
    assert.equal(
      ((await managerCreate.json()) as { organizationId: string }).organizationId,
      organizationA.id
    );

    const wrongOrganization = await fetch(`${baseUrl}/api/products`, {
      headers: authHeaders('owner-b', organizationA.id),
    });
    assert.equal(wrongOrganization.status, 404);
    const inactive = await fetch(`${baseUrl}/api/products`, {
      headers: authHeaders('inactive', organizationA.id),
    });
    assert.equal(inactive.status, 401);
  });
});
