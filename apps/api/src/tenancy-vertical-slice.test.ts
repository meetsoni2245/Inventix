import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import express, { Router } from 'express';
import jwt from 'jsonwebtoken';
import { after, before, describe, it } from 'node:test';
import { createApp } from './app-factory';
import { createAuthenticate } from './middleware/authentication';
import { createRequireOrganizationContext } from './middleware/organization-context';
import { createOrganizationOnboardingService } from './modules/organizations/onboarding';
import { createOrganizationOnboardingRouter } from './modules/organizations/onboarding-routes';
import * as schema from './db/schema';
import { createTenantPurchaseOrderOperations } from './modules/purchase-orders/tenant-operations';
import { createPurchaseOrderService } from './modules/purchase-orders/service-factory';
import {
  createTenantPurchaseOrderRouter,
} from './modules/purchase-orders/tenant-routes';
import { createSqliteTenantProductPersistence } from './modules/products/sqlite-tenant-persistence';
import { createSqliteTenantInventoryPersistence } from './modules/inventory/sqlite-tenant-persistence';
import {
  createRequireInventoryTenantSchema,
  createTenantInventoryRouter,
} from './modules/inventory/tenant-routes';
import { createSqliteTenantSupplierPersistence } from './modules/suppliers/sqlite-tenant-persistence';
import {
  createRequireSupplierTenantSchema,
  createTenantSupplierRouter,
} from './modules/suppliers/tenant-routes';
import { createRequirePurchaseOrderTenantSchema } from './modules/purchase-orders/tenant-routes';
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
const allMigrations = [
  ...priorMigrations,
  '0003_tenant_products.sql',
  '0004_tenant_product_sku_index.sql',
  '0005_tenant_suppliers.sql',
  '0006_add_sale_transactions_and_items.sql',
  '0007_add_purchase_order_items_and_po_fields.sql',
];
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
  if (
    ![
      'organizations',
      'organization_memberships',
      'products',
      'suppliers',
      'purchase_orders',
    ].includes(table)
  ) {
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
    app.get('/inventory', createRequireInventoryTenantSchema(database), (_req, res) =>
      res.status(200).end()
    );
    app.get('/suppliers', createRequireSupplierTenantSchema(database), (_req, res) =>
      res.status(200).end()
    );
    app.get(
      '/purchase-orders',
      createRequirePurchaseOrderTenantSchema(database),
      (_req, res) => res.status(200).end()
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
      const inventoryResponse = await fetch(`http://127.0.0.1:${address.port}/inventory`);
      assert.equal(inventoryResponse.status, 503);
      assert.deepEqual(await inventoryResponse.json(), {
        error: {
          message: 'Inventory access is unavailable until tenant product ownership is enabled',
        },
      });
      const suppliersResponse = await fetch(`http://127.0.0.1:${address.port}/suppliers`);
      assert.equal(suppliersResponse.status, 503);
      assert.deepEqual(await suppliersResponse.json(), {
        error: {
          message: 'Supplier access is unavailable until tenant supplier ownership is enabled',
        },
      });
      const purchaseOrdersResponse = await fetch(
        `http://127.0.0.1:${address.port}/purchase-orders`
      );
      assert.equal(purchaseOrdersResponse.status, 503);
      assert.deepEqual(await purchaseOrdersResponse.json(), {
        error: {
          message: 'Purchase order access is unavailable until tenant ownership is enabled',
        },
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
      assert.equal((database.pragma('foreign_key_check') as unknown[]).length, 0);
    } finally {
      database.close();
    }
  });

  it('preserves legacy suppliers as unassigned when tenant ownership is added', () => {
    const database = new Database(':memory:');
    database.pragma('foreign_keys = ON');
    try {
      applyMigrations(database, [
        ...priorMigrations,
        '0003_tenant_products.sql',
        '0004_tenant_product_sku_index.sql',
      ]);
      database
        .prepare(
          `INSERT INTO suppliers (id, name)
           VALUES ('legacy-supplier', 'Legacy supplier')`
        )
        .run();

      applyMigration(database, '0005_tenant_suppliers.sql');

      const legacy = database
        .prepare('SELECT id, organization_id AS organizationId FROM suppliers WHERE id = ?')
        .get('legacy-supplier') as { id: string; organizationId: string | null };
      assert.deepEqual(legacy, { id: 'legacy-supplier', organizationId: null });
      assert.equal((database.pragma('foreign_key_check') as unknown[]).length, 0);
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
  let organizationOnboardingService: ReturnType<
    typeof createOrganizationOnboardingService
  >;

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
    const created = organizationOnboardingService.create(userId, { name });

    return {
      id: created.id,
      membership: {
        userId: created.membership.userId,
        role: created.membership.role,
      },
    };
  }

  before(async () => {
    applyMigrations(database);
    addUser(database, 'owner-a', 'staff');
    addUser(database, 'owner-b');
    addUser(database, 'manager-a');
    addUser(database, 'staff-a', 'admin');
    addUser(database, 'inactive', 'user', 0);
    addUser(database, 'membership-list-user');
    addUser(database, 'empty-membership-user');

    organizationOnboardingService = createOrganizationOnboardingService(database);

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
        organizationOnboardingService
      ),
      tenantProductsRouter: createTenantProductRouter(
        createRequireOrganizationContext(database),
        createSqliteTenantProductPersistence(database),
        createRequireProductTenantSchema(database)
      ),
      tenantInventoryRouter: createTenantInventoryRouter(
        createRequireOrganizationContext(database),
        createSqliteTenantInventoryPersistence(database),
        createRequireInventoryTenantSchema(database)
      ),
      tenantSuppliersRouter: createTenantSupplierRouter(
        createRequireOrganizationContext(database),
        createSqliteTenantSupplierPersistence(database),
        createRequireSupplierTenantSchema(database)
      ),
      tenantPurchaseOrdersRouter: createTenantPurchaseOrderRouter(
        createRequireOrganizationContext(database),
        createRequirePurchaseOrderTenantSchema(database),
        createPurchaseOrderService(
          createTenantPurchaseOrderOperations(database, drizzle(database, { schema }))
        )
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

  it('does not allow authenticated users to create organizations through the public API', async () => {
    const organizationsBefore = count(database, 'organizations');
    const membershipsBefore = count(database, 'organization_memberships');

    const response = await fetch(`${baseUrl}/api/organizations`, {
      method: 'POST',
      headers: {
        ...Object.fromEntries(authHeaders('owner-a')),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Unauthorized Organization' }),
    });

    assert.equal(response.status, 404);
    assert.equal(count(database, 'organizations'), organizationsBefore);
    assert.equal(count(database, 'organization_memberships'), membershipsBefore);

    const membershipResponse = await fetch(`${baseUrl}/api/organizations`, {
      headers: authHeaders('owner-a'),
    });

    assert.equal(membershipResponse.status, 200);
    assert.deepEqual(await membershipResponse.json(), []);
  });

  it('allows a database-authenticated global administrator to create an organization', async () => {
    const response = await fetch(`${baseUrl}/api/organizations`, {
      method: 'POST',
      headers: {
        ...Object.fromEntries(authHeaders('staff-a', undefined, 'user')),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Administrator Organization' }),
    });

    assert.equal(response.status, 201);
    const created = (await response.json()) as {
      id: string;
      membership: { userId: string; role: string };
    };
    assert.equal(created.membership.userId, 'staff-a');
    assert.equal(created.membership.role, 'Owner');
  });

  it('enforces tenant-safe supplier CRUD, membership roles, validation, and PO delete constraints', async () => {
    const organizationA = await createOrganization('owner-a', 'Supplier Organization A');
    const organizationB = await createOrganization('owner-b', 'Supplier Organization B');
    addMembership(database, organizationA.id, 'manager-a', 'Manager');
    addMembership(database, organizationA.id, 'staff-a', 'Staff');

    const missingContext = await fetch(`${baseUrl}/api/suppliers`, {
      headers: authHeaders('owner-a'),
    });
    assert.equal(missingContext.status, 400);
    assert.equal(
      (await fetch(`${baseUrl}/api/purchase-orders`, { headers: authHeaders('owner-a') })).status,
      400
    );

    const ownerAHeaders = authHeaders('owner-a', organizationA.id, 'admin');
    const ownerBHeaders = authHeaders('owner-b', organizationB.id);
    const createResponse = await fetch(`${baseUrl}/api/suppliers`, {
      method: 'POST',
      headers: {
        ...Object.fromEntries(ownerAHeaders),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: '  Organization A supplier  ',
        email: '  supplier@example.test ',
        phone: '  555-0100 ',
        address: '  Warehouse Road ',
        organizationId: organizationB.id,
      }),
    });
    assert.equal(createResponse.status, 201);
    const created = (await createResponse.json()) as {
      id: string;
      organizationId: string;
      name: string;
      email: string;
      phone: string;
      address: string;
    };
    assert.equal(created.organizationId, organizationA.id);
    assert.equal(created.name, 'Organization A supplier');
    assert.equal(created.email, 'supplier@example.test');
    assert.equal(created.phone, '555-0100');
    assert.equal(created.address, 'Warehouse Road');

    const ownerAList = await fetch(`${baseUrl}/api/suppliers`, { headers: ownerAHeaders });
    assert.equal(ownerAList.status, 200);
    assert.deepEqual(
      ((await ownerAList.json()) as Array<{ id: string }>).map(({ id }) => id),
      [created.id]
    );
    const ownerBList = await fetch(`${baseUrl}/api/suppliers`, { headers: ownerBHeaders });
    assert.equal(ownerBList.status, 200);
    assert.deepEqual(await ownerBList.json(), []);

    database
      .prepare(`INSERT INTO suppliers (id, name) VALUES ('unassigned-legacy', 'Legacy supplier')`)
      .run();
    const legacyHidden = await fetch(`${baseUrl}/api/suppliers`, { headers: ownerAHeaders });
    assert.deepEqual(
      ((await legacyHidden.json()) as Array<{ id: string }>).map(({ id }) => id),
      [created.id]
    );

    for (const response of [
      await fetch(`${baseUrl}/api/suppliers/${created.id}`, { headers: ownerBHeaders }),
      await fetch(`${baseUrl}/api/suppliers/${created.id}`, {
        method: 'PATCH',
        headers: {
          ...Object.fromEntries(ownerBHeaders),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name: 'Cross-tenant edit' }),
      }),
      await fetch(`${baseUrl}/api/suppliers/${created.id}`, {
        method: 'DELETE',
        headers: ownerBHeaders,
      }),
    ]) {
      assert.equal(response.status, 404);
    }

    const staffHeaders = authHeaders('staff-a', organizationA.id, 'admin');
    for (const [method, body] of [
      ['POST', { name: 'Staff supplier' }],
      ['PATCH', { name: 'Staff edit' }],
      ['DELETE', undefined],
    ] as const) {
      const response = await fetch(
        `${baseUrl}/api/suppliers${method === 'POST' ? '' : `/${created.id}`}`,
        {
          method,
          headers: {
            ...Object.fromEntries(staffHeaders),
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }
      );
      assert.equal(response.status, 403);
    }

    const invalidCreate = await fetch(`${baseUrl}/api/suppliers`, {
      method: 'POST',
      headers: {
        ...Object.fromEntries(ownerAHeaders),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: '   ' }),
    });
    assert.equal(invalidCreate.status, 400);
    const invalidEmail = await fetch(`${baseUrl}/api/suppliers`, {
      method: 'POST',
      headers: {
        ...Object.fromEntries(ownerAHeaders),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Invalid email supplier', email: 'invalid' }),
    });
    assert.equal(invalidEmail.status, 400);
    assert.equal(count(database, 'suppliers'), 2);

    const managerHeaders = authHeaders('manager-a', organizationA.id);
    const managerUpdate = await fetch(`${baseUrl}/api/suppliers/${created.id}`, {
      method: 'PATCH',
      headers: {
        ...Object.fromEntries(managerHeaders),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Updated supplier', email: '   ', phone: ' ' }),
    });
    assert.equal(managerUpdate.status, 200);
    const updated = (await managerUpdate.json()) as {
      name: string;
      email: string | null;
      phone: string | null;
    };
    assert.equal(updated.name, 'Updated supplier');
    assert.equal(updated.email, null);
    assert.equal(updated.phone, null);

    const managerCreate = await fetch(`${baseUrl}/api/suppliers`, {
      method: 'POST',
      headers: {
        ...Object.fromEntries(managerHeaders),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Manager supplier' }),
    });
    assert.equal(managerCreate.status, 201);

    const productResponse = await fetch(`${baseUrl}/api/products`, {
      method: 'POST',
      headers: {
        ...Object.fromEntries(ownerAHeaders),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'PO reference product',
        sku: 'SUP-PO-001',
        unitPriceInCents: 500,
      }),
    });
    assert.equal(productResponse.status, 201);
    const product = (await productResponse.json()) as { id: string };
    database
      .prepare(
        `INSERT INTO purchase_orders
           (id, supplier_id, product_id, organization_id, po_number, subtotal_in_cents,
            quantity, unit_price_in_cents, total_price_in_cents)
           VALUES ('supplier-order', ?, ?, ?, 'PO-SUPPLIER-ORDER', 500, 1, 500, 500)`
      )
      .run(created.id, product.id, organizationA.id);

    const blockedDelete = await fetch(`${baseUrl}/api/suppliers/${created.id}`, {
      method: 'DELETE',
      headers: ownerAHeaders,
    });
    assert.equal(blockedDelete.status, 409);
    assert.equal(
      database.prepare('SELECT id FROM suppliers WHERE id = ?').get(created.id) !== undefined,
      true
    );

    const unreferencedCreate = await fetch(`${baseUrl}/api/suppliers`, {
      method: 'POST',
      headers: {
        ...Object.fromEntries(ownerAHeaders),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Unreferenced supplier' }),
    });
    const unreferenced = (await unreferencedCreate.json()) as { id: string };
    const deleted = await fetch(`${baseUrl}/api/suppliers/${unreferenced.id}`, {
      method: 'DELETE',
      headers: ownerAHeaders,
    });
    assert.equal(deleted.status, 200);
    assert.equal(
      database.prepare('SELECT id FROM suppliers WHERE id = ?').get(unreferenced.id),
      undefined
    );

    database
      .prepare(
        `UPDATE organization_memberships
           SET status = 'removed', ended_at = CURRENT_TIMESTAMP
           WHERE organization_id = ? AND user_id = ?`
      )
      .run(organizationA.id, 'manager-a');
    assert.equal(
      (
        await fetch(`${baseUrl}/api/suppliers`, {
          headers: managerHeaders,
        })
      ).status,
      404
    );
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
    const barcodeLookup = await fetch(`${baseUrl}/api/products/barcode/A-BARCODE`, {
      headers: authHeaders('owner-a', organizationA.id),
    });
    assert.equal(barcodeLookup.status, 200);
    assert.equal(((await barcodeLookup.json()) as { id: string }).id, productA.id);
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

  it('enforces tenant ownership and inventory invariants over authenticated API routes', async () => {
    const organizationA = await createOrganization('owner-a', 'Inventory Organization A');
    const organizationB = await createOrganization('owner-b', 'Inventory Organization B');
    addMembership(database, organizationA.id, 'manager-a', 'Manager');
    addMembership(database, organizationA.id, 'staff-a', 'Staff');

    async function createProduct(userId: string, organizationId: string, sku: string) {
      const response = await fetch(`${baseUrl}/api/products`, {
        method: 'POST',
        headers: {
          ...Object.fromEntries(authHeaders(userId, organizationId)),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name: sku, sku, unitPriceInCents: 500 }),
      });
      assert.equal(response.status, 201);
      return (await response.json()) as { id: string };
    }

    const productA = await createProduct('owner-a', organizationA.id, 'INV-A-001');
    const productB = await createProduct('owner-b', organizationB.id, 'INV-B-001');
    const inventoryA = database
      .prepare('SELECT id, quantity, reserved_quantity AS reservedQuantity FROM inventory WHERE product_id = ?')
      .get(productA.id) as { id: string; quantity: number; reservedQuantity: number };
    const inventoryB = database
      .prepare('SELECT id FROM inventory WHERE product_id = ?')
      .get(productB.id) as { id: string };

    const ownerAHeaders = authHeaders('owner-a', organizationA.id);
    const ownerBHeaders = authHeaders('owner-b', organizationB.id);
    assert.equal((await fetch(`${baseUrl}/api/inventory`)).status, 401);
    const listedA = await fetch(`${baseUrl}/api/inventory`, { headers: ownerAHeaders });
    assert.equal(listedA.status, 200);
    assert.deepEqual(
      ((await listedA.json()) as Array<{ productId: string }>).map(({ productId }) => productId),
      [productA.id]
    );

    for (const response of [
      await fetch(`${baseUrl}/api/inventory/${inventoryA.id}`, { headers: ownerBHeaders }),
      await fetch(`${baseUrl}/api/inventory/product/${productA.id}`, { headers: ownerBHeaders }),
    ]) {
      assert.equal(response.status, 404);
    }
    assert.equal(
      (
        await fetch(`${baseUrl}/api/inventory/${inventoryB.id}`, {
          headers: ownerBHeaders,
        })
      ).status,
      200
    );

    assert.equal(
      (
        await fetch(`${baseUrl}/api/inventory`, {
          headers: authHeaders('owner-a'),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/inventory`, {
          headers: authHeaders('owner-b', organizationA.id),
        })
      ).status,
      404
    );

    database.prepare('DELETE FROM inventory WHERE product_id = ?').run(productA.id);
    const createInventory = (productId: string, organizationId: string) =>
      fetch(`${baseUrl}/api/inventory`, {
        method: 'POST',
        headers: {
          ...Object.fromEntries(authHeaders('owner-a', organizationId)),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          productId,
          quantity: 8,
          reservedQuantity: 3,
          reorderLevel: 2,
          organizationId: organizationB.id,
        }),
      });
    const createdResponse = await createInventory(productA.id, organizationA.id);
    assert.equal(createdResponse.status, 201);
    const created = (await createdResponse.json()) as {
      id: string;
      productId: string;
      quantity: number;
      reservedQuantity: number;
    };
    assert.equal(created.productId, productA.id);
    assert.equal(created.quantity, 8);
    assert.equal(created.reservedQuantity, 3);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/inventory/${created.id}`, {
          headers: ownerAHeaders,
        })
      ).status,
      200
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/sales`, { headers: ownerAHeaders })).status,
      503
    );

    assert.equal((await createInventory(productB.id, organizationA.id)).status, 404);

    const legacyProductId = randomUUID();
    database
      .prepare(
        `INSERT INTO products (id, name, sku, unit_price_in_cents)
         VALUES (?, 'Unassigned legacy product', ?, 100)`
      )
      .run(legacyProductId, `LEGACY-${legacyProductId}`);
    const legacyInventoryId = randomUUID();
    database
      .prepare(
        `INSERT INTO inventory (id, product_id, quantity, reserved_quantity, reorder_level)
         VALUES (?, ?, 4, 0, 1)`
      )
      .run(legacyInventoryId, legacyProductId);
    assert.equal((await createInventory(legacyProductId, organizationA.id)).status, 404);
    const inventoryListAfterLegacy = (await (
      await fetch(`${baseUrl}/api/inventory`, { headers: ownerAHeaders })
    ).json()) as Array<{ id: string }>;
    assert.equal(inventoryListAfterLegacy.some(({ id }) => id === legacyInventoryId), false);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/inventory/${legacyInventoryId}`, {
          headers: ownerAHeaders,
        })
      ).status,
      404
    );

    const beforeCrossTenantMutation = database
      .prepare('SELECT quantity FROM inventory WHERE id = ?')
      .get(created.id) as { quantity: number };
    assert.equal(
      (
        await fetch(`${baseUrl}/api/inventory/${created.id}`, {
          method: 'PATCH',
          headers: { ...Object.fromEntries(ownerBHeaders), 'Content-Type': 'application/json' },
          body: JSON.stringify({ quantity: 99 }),
        })
      ).status,
      404
    );
    assert.equal(
      (database.prepare('SELECT quantity FROM inventory WHERE id = ?').get(created.id) as {
        quantity: number;
      }).quantity,
      beforeCrossTenantMutation.quantity
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/inventory/${created.id}`, {
          method: 'DELETE',
          headers: ownerBHeaders,
        })
      ).status,
      404
    );

    const managerUpdate = await fetch(`${baseUrl}/api/inventory/${created.id}`, {
      method: 'PATCH',
      headers: {
        ...Object.fromEntries(authHeaders('manager-a', organizationA.id)),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reorderLevel: 4 }),
    });
    assert.equal(managerUpdate.status, 200);

    const staffHeaders = authHeaders('staff-a', organizationA.id, 'Owner');
    assert.equal(
      (
        await fetch(`${baseUrl}/api/inventory/${created.id}`, {
          method: 'PATCH',
          headers: { ...Object.fromEntries(staffHeaders), 'Content-Type': 'application/json' },
          body: JSON.stringify({ reorderLevel: 10 }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/inventory/${created.id}`, {
          method: 'DELETE',
          headers: staffHeaders,
        })
      ).status,
      403
    );

    const invalidQuantityResponse = await fetch(`${baseUrl}/api/inventory/${created.id}`, {
      method: 'PATCH',
      headers: { ...Object.fromEntries(ownerAHeaders), 'Content-Type': 'application/json' },
      body: JSON.stringify({ quantity: 2 }),
    });
    assert.equal(invalidQuantityResponse.status, 409);
    assert.deepEqual(
      database
        .prepare('SELECT quantity, reserved_quantity AS reservedQuantity FROM inventory WHERE id = ?')
        .get(created.id),
      { quantity: 8, reservedQuantity: 3 }
    );

    const invalidInventoryUpdates = [
      { quantity: -1 },
      { reservedQuantity: -1 },
      { reorderLevel: -1 },
      { quantity: 2, reservedQuantity: 3 },
    ];
    for (const input of invalidInventoryUpdates) {
      const beforeInvalidUpdate = database
        .prepare(
          `SELECT quantity, reserved_quantity AS reservedQuantity, reorder_level AS reorderLevel
           FROM inventory WHERE id = ?`
        )
        .get(created.id);
      const response = await fetch(`${baseUrl}/api/inventory/${created.id}`, {
        method: 'PATCH',
        headers: {
          ...Object.fromEntries(ownerAHeaders),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(input),
      });

      assert.equal(response.status, 400);
      assert.deepEqual(
        database
          .prepare(
            `SELECT quantity, reserved_quantity AS reservedQuantity, reorder_level AS reorderLevel
             FROM inventory WHERE id = ?`
          )
          .get(created.id),
        beforeInvalidUpdate
      );
    }

    const validUpdate = await fetch(`${baseUrl}/api/inventory/${created.id}`, {
      method: 'PATCH',
      headers: { ...Object.fromEntries(ownerAHeaders), 'Content-Type': 'application/json' },
      body: JSON.stringify({ reorderLevel: 5 }),
    });
    assert.equal(validUpdate.status, 200);
    assert.equal(((await validUpdate.json()) as { reorderLevel: number }).reorderLevel, 5);

    const validDelete = await fetch(`${baseUrl}/api/inventory/${created.id}`, {
      method: 'DELETE',
      headers: ownerAHeaders,
    });
    assert.equal(validDelete.status, 200);
    assert.equal(database.prepare('SELECT id FROM inventory WHERE id = ?').get(created.id), undefined);

    database
      .prepare(
        `UPDATE organization_memberships
         SET status = 'removed', ended_at = CURRENT_TIMESTAMP
         WHERE organization_id = ? AND user_id = ?`
      )
      .run(organizationA.id, 'manager-a');
    assert.equal(
      (
        await fetch(`${baseUrl}/api/inventory`, {
          headers: authHeaders('manager-a', organizationA.id),
        })
      ).status,
      404
    );

    database
      .prepare('UPDATE organizations SET status = ? WHERE id = ?')
      .run('suspended', organizationA.id);
    assert.equal(
      (await fetch(`${baseUrl}/api/inventory`, { headers: ownerAHeaders })).status,
      404
    );
  });

  it('enforces tenant-safe purchase-order routes and Owner/Manager write permissions', async () => {
    const organizationA = await createOrganization('owner-a', 'Purchase order Organization A');
    const organizationB = await createOrganization('owner-b', 'Purchase order Organization B');
    addMembership(database, organizationA.id, 'manager-a', 'Manager');
    addMembership(database, organizationA.id, 'staff-a', 'Staff');

    const ownerAHeaders = authHeaders('owner-a', organizationA.id);
    const ownerBHeaders = authHeaders('owner-b', organizationB.id);
    const staffHeaders = authHeaders('staff-a', organizationA.id, 'admin');

    assert.equal(
      (
        await fetch(`${baseUrl}/api/purchase-orders`, {
          headers: authHeaders('owner-a'),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/purchase-orders`, {
          headers: authHeaders('owner-a', 'invalid-organization'),
        })
      ).status,
      404
    );

    async function createSupplier(headers: Headers, name: string): Promise<string> {
      const response = await fetch(`${baseUrl}/api/suppliers`, {
        method: 'POST',
        headers: { ...Object.fromEntries(headers), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      assert.equal(response.status, 201);
      return ((await response.json()) as { id: string }).id;
    }

    async function createProduct(
      headers: Headers,
      name: string,
      sku: string
    ): Promise<string> {
      const response = await fetch(`${baseUrl}/api/products`, {
        method: 'POST',
        headers: { ...Object.fromEntries(headers), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, sku, unitPriceInCents: 500 }),
      });
      assert.equal(response.status, 201);
      return ((await response.json()) as { id: string }).id;
    }

    async function createOrder(
      headers: Headers,
      supplierId: string,
      productId: string
    ): Promise<string> {
      const response = await fetch(`${baseUrl}/api/purchase-orders`, {
        method: 'POST',
        headers: { ...Object.fromEntries(headers), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplierId,
          items: [{ productId, orderedQuantity: 2, unitPriceInCents: 500 }],
          status: 'pending',
        }),
      });
      assert.equal(response.status, 201);
      return ((await response.json()) as { id: string }).id;
    }

    const supplierA = await createSupplier(ownerAHeaders, 'PO Supplier A');
    const supplierB = await createSupplier(ownerBHeaders, 'PO Supplier B');
    const productA = await createProduct(ownerAHeaders, 'PO Product A', 'PO-A-001');
    const productB = await createProduct(ownerBHeaders, 'PO Product B', 'PO-B-001');
    const orderA = await createOrder(ownerAHeaders, supplierA, productA);
    const orderB = await createOrder(ownerBHeaders, supplierB, productB);

    const listA = await fetch(`${baseUrl}/api/purchase-orders/`, { headers: ownerAHeaders });
    assert.equal(listA.status, 200);
    assert.deepEqual(
      ((await listA.json()) as Array<{ id: string }>).map(({ id }) => id),
      [orderA]
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/purchase-orders/${orderB}`, {
          headers: ownerAHeaders,
        })
      ).status,
      404
    );
    assert.deepEqual(
      await (
        await fetch(`${baseUrl}/api/purchase-orders/supplier/${supplierB}`, {
          headers: ownerAHeaders,
        })
      ).json(),
      []
    );
    assert.deepEqual(
      await (
        await fetch(`${baseUrl}/api/purchase-orders/product/${productB}`, {
          headers: ownerAHeaders,
        })
      ).json(),
      []
    );

    const staffList = await fetch(`${baseUrl}/api/purchase-orders`, {
      headers: staffHeaders,
    });
    assert.equal(staffList.status, 200);
    assert.deepEqual(
      ((await staffList.json()) as Array<{ id: string }>).map(({ id }) => id),
      [orderA]
    );
    const deniedCreate = await fetch(`${baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: { ...Object.fromEntries(staffHeaders), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        supplierId: supplierA,
        productId: productA,
        quantity: 1,
        unitPriceInCents: 500,
        totalPriceInCents: 500,
      }),
    });
    assert.equal(deniedCreate.status, 403);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/purchase-orders/${orderA}`, {
          method: 'PATCH',
          headers: { ...Object.fromEntries(staffHeaders), 'Content-Type': 'application/json' },
          body: JSON.stringify({ quantity: 1, totalPriceInCents: 500 }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/purchase-orders/${orderA}/receive`, {
          method: 'POST',
          headers: staffHeaders,
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/purchase-orders/${orderA}`, {
          method: 'DELETE',
          headers: staffHeaders,
        })
      ).status,
      403
    );

    const managerHeaders = authHeaders('manager-a', organizationA.id, 'Owner');
    const managerOrder = await createOrder(managerHeaders, supplierA, productA);
    const managerUpdate = await fetch(
      `${baseUrl}/api/purchase-orders/${managerOrder}`,
      {
        method: 'PATCH',
        headers: {
          ...Object.fromEntries(managerHeaders),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ quantity: 3, totalPriceInCents: 1500 }),
      }
    );
    assert.equal(managerUpdate.status, 200);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/purchase-orders/${managerOrder}`, {
          method: 'DELETE',
          headers: managerHeaders,
        })
      ).status,
      200
    );

    const crossTenantReceive = await fetch(
      `${baseUrl}/api/purchase-orders/${orderB}/receive`,
      { method: 'POST', headers: ownerAHeaders }
    );
    assert.equal(crossTenantReceive.status, 404);
    assert.equal(
      (
        database
          .prepare('SELECT quantity FROM inventory WHERE product_id = ?')
          .get(productB) as { quantity: number }
      ).quantity,
      0
    );
    assert.equal(
      (
        database
          .prepare('SELECT status FROM purchase_orders WHERE id = ?')
          .get(orderB) as { status: string }
      ).status,
      'pending'
    );

    const validReceive = await fetch(`${baseUrl}/api/purchase-orders/${orderB}/receive`, {
      method: 'POST',
      headers: ownerBHeaders,
    });
    assert.equal(validReceive.status, 200);
    assert.equal(
      (
        database
          .prepare('SELECT quantity FROM inventory WHERE product_id = ?')
          .get(productB) as { quantity: number }
      ).quantity,
      2
    );

    database
      .prepare(
        `UPDATE organization_memberships
         SET status = 'removed', ended_at = CURRENT_TIMESTAMP
         WHERE organization_id = ? AND user_id = ?`
      )
      .run(organizationA.id, 'manager-a');
    assert.equal(
      (
        await fetch(`${baseUrl}/api/purchase-orders`, {
          headers: authHeaders('manager-a', organizationA.id),
        })
      ).status,
      404
    );
  });

  it('lists only the authenticated user active organization memberships', async () => {
    const activeOne = await createOrganization('owner-a', 'Membership list one');
    const activeTwo = await createOrganization('owner-a', 'Membership list two');
    const removed = await createOrganization('owner-a', 'Membership list removed');
    const suspended = await createOrganization('owner-a', 'Membership list suspended');
    addMembership(database, activeOne.id, 'membership-list-user', 'Manager');
    addMembership(database, activeTwo.id, 'membership-list-user', 'Staff');
    addMembership(database, removed.id, 'membership-list-user', 'Staff');
    addMembership(database, suspended.id, 'membership-list-user', 'Owner');
    database
      .prepare(
        `UPDATE organization_memberships
         SET status = 'removed', ended_at = CURRENT_TIMESTAMP
         WHERE organization_id = ? AND user_id = ?`
      )
      .run(removed.id, 'membership-list-user');
    database
      .prepare('UPDATE organizations SET status = ? WHERE id = ?')
      .run('suspended', suspended.id);

    const response = await fetch(
      `${baseUrl}/api/organizations?userId=owner-a`,
      { headers: authHeaders('membership-list-user') }
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [
      {
        organizationId: activeOne.id,
        organizationName: 'Membership list one',
        role: 'Manager',
        status: 'active',
      },
      {
        organizationId: activeTwo.id,
        organizationName: 'Membership list two',
        role: 'Staff',
        status: 'active',
      },
    ]);

    const unauthenticatedResponse = await fetch(`${baseUrl}/api/organizations`);
    assert.equal(unauthenticatedResponse.status, 401);

    const emptyResponse = await fetch(`${baseUrl}/api/organizations`, {
      headers: authHeaders('empty-membership-user'),
    });
    assert.equal(emptyResponse.status, 200);
    assert.deepEqual(await emptyResponse.json(), []);

    const disabledResponse = await fetch(`${baseUrl}/api/organizations`, {
      headers: authHeaders('inactive'),
    });
    assert.equal(disabledResponse.status, 401);
  });
});
