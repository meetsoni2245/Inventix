import { deleteTestDbAndSidecars } from './integration-test-db-cleanup';
import assert from 'node:assert/strict';
import { describe, it, beforeEach, before, after } from 'node:test';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { eq } from 'drizzle-orm';
import { ConflictError, NotFoundError } from './errors';
import * as schema from '../db/schema';
import { DRIZZLE_MIGRATIONS_PATH } from '../config/database-path';

let db: typeof import('../db').db;
let sqlite: typeof import('../db').sqlite;
let productService: typeof import('../modules/products/service');
let returnService: typeof import('../modules/returns/service');
let inventoryService: typeof import('../modules/inventory/service');
let stockEventService: typeof import('../modules/stock-events/service');

function returnId(records: Awaited<ReturnType<typeof createReturn>>): string {
  assert.equal(records.length, 1);
  return records[0].id;
}

const returnContext = {
  organizationId: 'errors-test-organization',
  userId: 'errors-test-user',
  role: 'Owner' as const,
};

function createReturn(input: Parameters<typeof returnService.createReturn>[0]) {
  return returnService.createReturn(input, returnContext);
}

function getReturnById(id: string) {
  return returnService.getReturnById(id, returnContext);
}

function updateReturn(
  id: string,
  input: Parameters<typeof returnService.updateReturn>[1]
) {
  return returnService.updateReturn(id, input, returnContext);
}

function deleteReturn(id: string) {
  return returnService.deleteReturn(id, returnContext);
}


// Remove any leftover test database BEFORE opening a connection to it, so a
// connection is never open while the file is deleted or recreated.
deleteTestDbAndSidecars();

before(async () => {
  const [
    dbModule,
    productModule,
    returnModule,
    inventoryModule,
    stockEventModule,
  ] = await Promise.all([
    import('../db'),
    import('../modules/products/service'),
    import('../modules/returns/service'),
    import('../modules/inventory/service'),
    import('../modules/stock-events/service'),
  ]);

  db = dbModule.db;
  sqlite = dbModule.sqlite;
  productService = productModule;
  returnService = returnModule;
  inventoryService = inventoryModule;
  stockEventService = stockEventModule;

  migrate(db, { migrationsFolder: DRIZZLE_MIGRATIONS_PATH });
});

after(() => {
  let cleanupError: unknown;

  try {
    sqlite.close();
  } catch (error) {
    cleanupError = error;
  }

  try {
    deleteTestDbAndSidecars();
  } catch (error) {
    if (
      !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
    ) {
      cleanupError ??= error;
    }
  }

  if (cleanupError !== undefined) {
    throw cleanupError;
  }
});

// Clean all tables in dependency order before each test
function cleanTables(): void {
  sqlite.exec('PRAGMA foreign_keys = OFF');
  const tables = [
    'sales',
    'stock_events',
    'inventory',
    'returns',
    'forecasts',
    'replenishments',
    'purchase_orders',
    'products',
    'suppliers',
    'users',
  ];
  for (const table of tables) {
    sqlite.exec(`DELETE FROM ${table}`);
  }
  sqlite.exec('PRAGMA foreign_keys = ON');
}

describe('Product uniqueness conflict handling', () => {
  beforeEach(cleanTables);

  it('duplicate SKU creation returns ConflictError (409), not 500', async () => {
    const productData = {
      name: 'Test Product',
      sku: 'TEST-SKU-001',
      unitPriceInCents: 1000,
    };

    await productService.createProduct(productData);

    await assert.rejects(
      () => productService.createProduct(productData),
      (error: unknown) => {
        assert.ok(error instanceof ConflictError);
        assert.equal(error.statusCode, 409);
        assert.equal(error.message, "Product with SKU 'TEST-SKU-001' already exists");
        return true;
      }
    );
  });

  it('duplicate barcode creation returns ConflictError (409), not 500', async () => {
    await productService.createProduct({
      name: 'Product One',
      sku: 'BC-SKU-001',
      barcode: 'BC-BARCODE-001',
      unitPriceInCents: 1000,
    });

    await assert.rejects(
      () =>
        productService.createProduct({
          name: 'Product Two',
          sku: 'BC-SKU-002',
          barcode: 'BC-BARCODE-001',
          unitPriceInCents: 2000,
        }),
      (error: unknown) => {
        assert.ok(error instanceof ConflictError);
        assert.equal(error.statusCode, 409);
        assert.equal(error.message, "Product with Barcode 'BC-BARCODE-001' already exists");
        return true;
      }
    );
  });

  it('updating a product SKU to an existing SKU returns ConflictError (409)', async () => {
    await productService.createProduct({
      name: 'Existing Product',
      sku: 'EXISTING-SKU',
      unitPriceInCents: 1000,
    });

    const target = await productService.createProduct({
      name: 'Target Product',
      sku: 'TARGET-SKU',
      unitPriceInCents: 2000,
    });

    await assert.rejects(
      () => productService.updateProduct(target.id, { sku: 'EXISTING-SKU' }),
      (error: unknown) => {
        assert.ok(error instanceof ConflictError);
        assert.equal(error.statusCode, 409);
        assert.equal(error.message, "Product with SKU 'EXISTING-SKU' already exists");
        return true;
      }
    );
  });

  it('updating a product barcode to an existing barcode returns ConflictError (409)', async () => {
    await productService.createProduct({
      name: 'Existing Barcode Product',
      sku: 'EXISTING-BC-SKU',
      barcode: 'EXISTING-BC',
      unitPriceInCents: 1000,
    });

    const target = await productService.createProduct({
      name: 'Target Barcode Product',
      sku: 'TARGET-BC-SKU',
      barcode: 'TARGET-BC',
      unitPriceInCents: 2000,
    });

    await assert.rejects(
      () => productService.updateProduct(target.id, { barcode: 'EXISTING-BC' }),
      (error: unknown) => {
        assert.ok(error instanceof ConflictError);
        assert.equal(error.statusCode, 409);
        assert.equal(error.message, "Product with Barcode 'EXISTING-BC' already exists");
        return true;
      }
    );
  });

  it('concurrent duplicate SKU creation returns ConflictError, not 500', async () => {
    const organizationId = crypto.randomUUID();
    db.insert(schema.organizations)
      .values({ id: organizationId, name: 'Concurrent Product Organization' })
      .run();

    const productData = {
      organizationId,
      name: 'Concurrent Product',
      sku: 'CONCURRENT-SKU',
      unitPriceInCents: 1000,
    };

    const results = await Promise.allSettled([
      productService.createProduct(productData),
      productService.createProduct(productData),
      productService.createProduct(productData),
    ]);

    const fulfilled = results.filter(
      (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof productService.createProduct>>> =>
        r.status === 'fulfilled'
    );
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

    assert.equal(
      fulfilled.length,
      1,
      'exactly one concurrent creation should succeed'
    );
    assert.equal(rejected.length, 2, 'two concurrent creations should be rejected');
    for (const r of rejected) {
      assert.ok(r.reason instanceof ConflictError);
      assert.equal(r.reason.statusCode, 409);
      assert.equal(r.reason.message, "Product with SKU 'CONCURRENT-SKU' already exists");
    }
  });

  it('unrelated constraint error on update returns generic ConflictError (409), not SKU/barcode conflict', async () => {
    const product = await productService.createProduct({
      name: 'Valid Product',
      sku: 'VALID-UPDATE-SKU',
      unitPriceInCents: 1000,
    });

    // Violate NOT NULL constraint on name
    await assert.rejects(
      () => productService.updateProduct(product.id, { name: null as unknown as string }),
      (error: unknown) => {
        assert.ok(error instanceof ConflictError);
        assert.equal(error.statusCode, 409);
        assert.equal(
          error.message,
          'Product could not be updated due to a database constraint violation'
        );
        return true;
      }
    );
  });

  describe('handleProductConstraintError message mapping across SQLite error shapes', () => {
    it('maps SQLite 3.38+ style UNIQUE constraint on sku to SKU ConflictError', () => {
      const err = Object.assign(new Error('UNIQUE constraint failed: products.sku'), {
        code: 'SQLITE_CONSTRAINT_UNIQUE',
      });
      assert.throws(
        () => productService.handleProductConstraintError(err, { sku: 'TEST-SKU' }, 'create'),
        (e: unknown) => {
          assert.ok(e instanceof ConflictError);
          assert.equal((e as ConflictError).message, "Product with SKU 'TEST-SKU' already exists");
          return true;
        }
      );
    });

    it('maps SQLite style without table prefix on sku to generic ConflictError', () => {
      const err = Object.assign(new Error('UNIQUE constraint failed: sku'), {
        code: 'SQLITE_CONSTRAINT_UNIQUE',
      });
      assert.throws(
        () => productService.handleProductConstraintError(err, { sku: 'TEST-SKU' }, 'create'),
        (e: unknown) => {
          assert.ok(e instanceof ConflictError);
          assert.equal(
            (e as ConflictError).message,
            'Product could not be created due to a database constraint violation'
          );
          return true;
        }
      );
    });

    it('maps legacy unqualified column message to generic ConflictError', () => {
      const err = Object.assign(new Error('column sku is not unique'), {
        code: 'SQLITE_CONSTRAINT',
      });
      assert.throws(
        () => productService.handleProductConstraintError(err, { sku: 'TEST-SKU' }, 'create'),
        (e: unknown) => {
          assert.ok(e instanceof ConflictError);
          assert.equal(
            (e as ConflictError).message,
            'Product could not be created due to a database constraint violation'
          );
          return true;
        }
      );
    });

    it('maps UNIQUE constraint on barcode to Barcode ConflictError', () => {
      const err = Object.assign(new Error('UNIQUE constraint failed: products.barcode'), {
        code: 'SQLITE_CONSTRAINT_UNIQUE',
      });
      assert.throws(
        () => productService.handleProductConstraintError(err, { barcode: 'BARCODE-123' }, 'create'),
        (e: unknown) => {
          assert.ok(e instanceof ConflictError);
          assert.equal((e as ConflictError).message, "Product with Barcode 'BARCODE-123' already exists");
          return true;
        }
      );
    });

    it('maps unrelated unique constraint (e.g. inventory.product_id) to generic ConflictError', () => {
      const err = Object.assign(new Error('UNIQUE constraint failed: inventory.product_id'), {
        code: 'SQLITE_CONSTRAINT_UNIQUE',
      });
      assert.throws(
        () => productService.handleProductConstraintError(err, { sku: 'SKU-1', barcode: 'BC-1' }, 'create'),
        (e: unknown) => {
          assert.ok(e instanceof ConflictError);
          assert.equal(
            (e as ConflictError).message,
            'Product could not be created due to a database constraint violation'
          );
          return true;
        }
      );
    });

    it('does not classify unrelated unique constraint on inventory.sku as product SKU conflict', () => {
      const err = Object.assign(new Error('UNIQUE constraint failed: inventory.sku'), {
        code: 'SQLITE_CONSTRAINT_UNIQUE',
      });
      assert.throws(
        () => productService.handleProductConstraintError(err, { sku: 'SKU-1', barcode: 'BC-1' }, 'create'),
        (e: unknown) => {
          assert.ok(e instanceof ConflictError);
          assert.equal(
            (e as ConflictError).message,
            'Product could not be created due to a database constraint violation'
          );
          return true;
        }
      );
    });

    it('does not classify unrelated unique constraint on inventory.barcode as product Barcode conflict', () => {
      const err = Object.assign(new Error('UNIQUE constraint failed: inventory.barcode'), {
        code: 'SQLITE_CONSTRAINT_UNIQUE',
      });
      assert.throws(
        () => productService.handleProductConstraintError(err, { sku: 'SKU-1', barcode: 'BC-1' }, 'create'),
        (e: unknown) => {
          assert.ok(e instanceof ConflictError);
          assert.equal(
            (e as ConflictError).message,
            'Product could not be created due to a database constraint violation'
          );
          return true;
        }
      );
    });

    it('does not classify legacy column inventory.sku is not unique as product SKU conflict', () => {
      const err = Object.assign(new Error('column inventory.sku is not unique'), {
        code: 'SQLITE_CONSTRAINT',
      });
      assert.throws(
        () => productService.handleProductConstraintError(err, { sku: 'SKU-1', barcode: 'BC-1' }, 'update'),
        (e: unknown) => {
          assert.ok(e instanceof ConflictError);
          assert.equal(
            (e as ConflictError).message,
            'Product could not be updated due to a database constraint violation'
          );
          return true;
        }
      );
    });

    it('maps CHECK constraint to generic ConflictError', () => {
      const err = Object.assign(new Error('CHECK constraint failed: products.unit_price_in_cents >= 0'), {
        code: 'SQLITE_CONSTRAINT_CHECK',
      });
      assert.throws(
        () => productService.handleProductConstraintError(err, { sku: 'SKU-1' }, 'update'),
        (e: unknown) => {
          assert.ok(e instanceof ConflictError);
          assert.equal(
            (e as ConflictError).message,
            'Product could not be updated due to a database constraint violation'
          );
          return true;
        }
      );
    });

    it('rethrows non-constraint errors as-is', () => {
      const err = Object.assign(new Error('database is locked'), {
        code: 'SQLITE_BUSY',
      });
      assert.throws(
        () => productService.handleProductConstraintError(err, { sku: 'SKU-1' }, 'create'),
        (e: unknown) => e === err
      );
    });
  });

  it('deleting a product referenced by inventory returns ConflictError (409)', async () => {
    // createProduct already creates an inventory row for the product
    const product = await productService.createProduct({
      name: 'Referenced Product',
      sku: 'REF-SKU',
      unitPriceInCents: 1000,
    });

    await assert.rejects(
      () => productService.deleteProduct(product.id),
      (error: unknown) => {
        assert.ok(error instanceof ConflictError);
        assert.equal(error.statusCode, 409);
        return true;
      }
    );

    // Verify product still exists (not deleted)
    const stillExists = await productService.getProductById(product.id);
    assert.equal(stillExists.id, product.id);
  });

  it('deleting a product referenced by sales returns ConflictError (409)', async () => {
    const product = await productService.createProduct({
      name: 'Sold Product',
      sku: 'SOLD-SKU',
      unitPriceInCents: 1000,
    });

    // createProduct already created inventory; now create a sale referencing the product
    db.insert(schema.sales)
      .values({
        productId: product.id,
        quantity: 1,
        unitPriceInCents: 1000,
        totalPriceInCents: 1000,
      })
      .run();

    await assert.rejects(
      () => productService.deleteProduct(product.id),
      (error: unknown) => {
        assert.ok(error instanceof ConflictError);
        assert.equal(error.statusCode, 409);
        return true;
      }
    );

    const stillExists = await productService.getProductById(product.id);
    assert.equal(stillExists.id, product.id);
  });

  it('deleting a product with no dependents succeeds', async () => {
    const product = await productService.createProduct({
      name: 'Standalone Product',
      sku: 'STANDALONE-SKU',
      unitPriceInCents: 1000,
    });

    // Remove the inventory row that createProduct automatically created, so the
    // product has no dependents and can be deleted.
    db.delete(schema.inventory)
      .where(eq(schema.inventory.productId, product.id))
      .run();

    const deleted = await productService.deleteProduct(product.id);
    assert.equal(deleted.id, product.id);

    await assert.rejects(
      () => productService.getProductById(product.id),
      (error: unknown) => {
        assert.ok(error instanceof NotFoundError);
        return true;
      }
    );
  });
});

describe('Stock event inventory consistency', () => {
  beforeEach(cleanTables);

  it('does not deduct stock that is reserved', async () => {
    const product = await productService.createProduct({
      name: 'Reserved Stock Product',
      sku: 'RESERVED-STOCK-SKU',
      unitPriceInCents: 1000,
    });
    const stock = db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.productId, product.id))
      .get();
    assert.ok(stock);
    db.update(schema.inventory)
      .set({ quantity: 10, reservedQuantity: 7 })
      .where(eq(schema.inventory.id, stock.id))
      .run();

    await assert.rejects(
      () =>
        stockEventService.createStockEvent({
          productId: product.id,
          eventType: 'STOCK_OUT',
          quantity: 5,
        }, returnContext),
      ConflictError
    );

    const inventoryAfter = db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.productId, product.id))
      .get();
    assert.equal(inventoryAfter?.quantity, 10);
    assert.equal(inventoryAfter?.reservedQuantity, 7);
    assert.equal(db.select().from(schema.stockEvents).all().length, 0);
  });
});

describe('Inventory reservation consistency', () => {
  beforeEach(cleanTables);

  it('serializes concurrent quantity and reservation changes', async () => {
    const product = await productService.createProduct({
      name: 'Concurrent Inventory Product',
      sku: 'CONCURRENT-INVENTORY-SKU',
      unitPriceInCents: 1000,
    });
    const stock = db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.productId, product.id))
      .get();
    assert.ok(stock);
    db.update(schema.inventory)
      .set({ quantity: 10, reservedQuantity: 0 })
      .where(eq(schema.inventory.id, stock.id))
      .run();

    const results = await Promise.allSettled([
      inventoryService.updateInventory(stock.id, { quantity: 5 }),
      inventoryService.updateInventory(stock.id, { reservedQuantity: 10 }),
    ]);

    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
    const inventoryAfter = db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.id, stock.id))
      .get();
    assert.ok(inventoryAfter);
    assert.ok(inventoryAfter.reservedQuantity <= inventoryAfter.quantity);
  });
});

describe('Return creation transaction safety', () => {
  beforeEach(cleanTables);

  it('creating a return with a missing product fails safely without partial changes', async () => {
    await assert.rejects(
      () =>
        createReturn({
          productId: '00000000-0000-0000-0000-000000000000',
          quantity: 1,
        }),
      (error: unknown) => {
        assert.ok(error instanceof NotFoundError);
        return true;
      }
    );

    // Verify no return row was created (no partial database changes)
    const returns = db.select().from(schema.returns).all();
    assert.equal(returns.length, 0);
  });

  it('creating a return with missing inventory fails safely without partial changes', async () => {
    // Insert a product directly without creating an inventory row (bypasses
    // createProduct, which automatically creates inventory).
    db.insert(schema.products)
      .values({
        id: 'no-inv-product-id',
        name: 'No Inventory Product',
        sku: 'NO-INV-SKU',
        unitPriceInCents: 1000,
      })
      .run();

    await assert.rejects(
      () => createReturn({ productId: 'no-inv-product-id', quantity: 1 }),
      (error: unknown) => {
        assert.ok(error instanceof NotFoundError);
        return true;
      }
    );

    // Verify no return row was created
    const returns = db.select().from(schema.returns).all();
    assert.equal(returns.length, 0);
  });

  it('creating a return succeeds when product and inventory exist', async () => {
    const product = await productService.createProduct({
      name: 'Valid Product',
      sku: 'VALID-SKU',
      unitPriceInCents: 1000,
    });
    // createProduct already created the inventory row

    const created = await createReturn({
      productId: product.id,
      quantity: 2,
      reason: 'Customer return',
    });

    assert.equal(created[0]?.productId, product.id);
    assert.equal(created[0]?.quantity, 2);

    const returns = db.select().from(schema.returns).all();
    assert.equal(returns.length, 1);
  });

  it('receiving a pending return updates inventory and creates one RETURN event', async () => {
    const product = await productService.createProduct({
      name: 'Receivable Product',
      sku: 'RECEIVABLE-SKU',
      unitPriceInCents: 1000,
    });
    const created = await createReturn({
      productId: product.id,
      quantity: 3,
    });
    const inventoryBefore = db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.productId, product.id))
      .get();
    assert.ok(inventoryBefore);

    const received = await updateReturn(returnId(created), { status: 'received' });
    const inventoryAfter = db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.productId, product.id))
      .get();
    const returnEvents = db
      .select()
      .from(schema.stockEvents)
      .where(eq(schema.stockEvents.eventType, 'RETURN'))
      .all()
      .filter((event) => event.productId === product.id);

    assert.equal(received.status, 'received');
    assert.equal(inventoryAfter?.quantity, inventoryBefore.quantity + 3);
    assert.equal(returnEvents.length, 1);
    assert.equal(returnEvents[0].quantity, 3);
  });

  it('rejects approval transitions and keeps existing terminal statuses terminal', async () => {
    const product = await productService.createProduct({
      name: 'Return Decision Product',
      sku: 'RETURN-DECISION-SKU',
      unitPriceInCents: 1000,
    });
    const pendingApproval = await createReturn({
      productId: product.id,
      quantity: 1,
    });
    const pendingRejection = await createReturn({
      productId: product.id,
      quantity: 1,
    });

    await assert.rejects(
      () => updateReturn(returnId(pendingApproval), { status: 'approved' }),
      ConflictError
    );
    await assert.rejects(
      () => updateReturn(returnId(pendingRejection), { status: 'rejected' }),
      ConflictError
    );

    const legacyApprovedReturn = db
      .insert(schema.returns)
      .values({ productId: product.id, quantity: 1, status: 'approved' })
      .returning()
      .get();
    const legacyRejectedReturn = db
      .insert(schema.returns)
      .values({ productId: product.id, quantity: 1, status: 'rejected' })
      .returning()
      .get();
    assert.ok(legacyApprovedReturn);
    assert.ok(legacyRejectedReturn);

    await assert.rejects(
      () => updateReturn(legacyApprovedReturn.id, { status: 'pending' }),
      ConflictError
    );
    await assert.rejects(
      () => updateReturn(legacyApprovedReturn.id, { status: 'received' }),
      ConflictError
    );
    await assert.rejects(
      () => updateReturn(legacyRejectedReturn.id, { status: 'pending' }),
      ConflictError
    );
    await assert.rejects(
      () => updateReturn(legacyRejectedReturn.id, { status: 'received' }),
      ConflictError
    );

    assert.equal((await getReturnById(returnId(pendingApproval))).status, 'pending');
    assert.equal((await getReturnById(returnId(pendingRejection))).status, 'pending');
    assert.equal((await getReturnById(legacyApprovedReturn.id)).status, 'approved');
    assert.equal((await getReturnById(legacyRejectedReturn.id)).status, 'rejected');
    assert.equal(db.select().from(schema.stockEvents).all().length, 0);
  });

  it('does not reprocess a received return or alter its inventory and events', async () => {
    const product = await productService.createProduct({
      name: 'Received Product',
      sku: 'RECEIVED-SKU',
      unitPriceInCents: 1000,
    });
    const created = await createReturn({
      productId: product.id,
      quantity: 2,
    });
    await updateReturn(returnId(created), { status: 'received' });

    const inventoryBefore = db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.productId, product.id))
      .get();
    assert.ok(inventoryBefore);
    const eventCountBefore = db
      .select()
      .from(schema.stockEvents)
      .where(eq(schema.stockEvents.eventType, 'RETURN'))
      .all()
      .filter((event) => event.productId === product.id).length;

    await assert.rejects(
      () => updateReturn(returnId(created), { status: 'pending' }),
      ConflictError
    );
    await assert.rejects(
      () => updateReturn(returnId(created), { status: 'received' }),
      ConflictError
    );
    await assert.rejects(
      () => updateReturn(returnId(created), { quantity: 5 }),
      ConflictError
    );
    await assert.rejects(() => deleteReturn(returnId(created)), ConflictError);

    const inventoryAfter = db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.productId, product.id))
      .get();
    const returnEventsAfter = db
      .select()
      .from(schema.stockEvents)
      .where(eq(schema.stockEvents.eventType, 'RETURN'))
      .all()
      .filter((event) => event.productId === product.id);
    const returnAfter = await getReturnById(returnId(created));

    assert.equal(inventoryAfter?.quantity, inventoryBefore.quantity);
    assert.equal(returnEventsAfter.length, eventCountBefore);
    assert.equal(returnAfter.status, 'received');
    assert.equal(returnAfter.quantity, 2);
  });

  it('rejects creating a return with a non-pending status', async () => {
    const product = await productService.createProduct({
      name: 'Invalid Initial Status Product',
      sku: 'INVALID-STATUS-SKU',
      unitPriceInCents: 1000,
    });

    await assert.rejects(
      () =>
        createReturn({
          productId: product.id,
          quantity: 1,
          status: 'received',
        }),
      ConflictError
    );

    assert.equal(db.select().from(schema.returns).all().length, 0);
  });

  it('rolls back inventory and RETURN event when final status update fails', async () => {
    const product = await productService.createProduct({
      name: 'Rollback Return Product',
      sku: 'ROLLBACK-RETURN-SKU',
      unitPriceInCents: 1000,
    });
    const created = await createReturn({
      productId: product.id,
      quantity: 4,
    });
    const inventoryBefore = db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.productId, product.id))
      .get();
    assert.ok(inventoryBefore);

    sqlite.exec(`
      CREATE TRIGGER fail_received_return_update
      BEFORE UPDATE OF status ON returns
      WHEN NEW.status = 'received'
      BEGIN
        SELECT RAISE(ABORT, 'simulated return status update failure');
      END;
    `);

    try {
      await assert.rejects(
        () => updateReturn(returnId(created), { status: 'received' }),
        /simulated return status update failure/
      );
    } finally {
      sqlite.exec('DROP TRIGGER IF EXISTS fail_received_return_update');
    }

    const inventoryAfter = db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.productId, product.id))
      .get();
    const returnEvents = db
      .select()
      .from(schema.stockEvents)
      .where(eq(schema.stockEvents.eventType, 'RETURN'))
      .all()
      .filter((event) => event.productId === product.id);
    const returnAfter = await getReturnById(returnId(created));

    assert.equal(inventoryAfter?.quantity, inventoryBefore.quantity);
    assert.equal(returnEvents.length, 0);
    assert.equal(returnAfter.status, 'pending');
  });

  it('sqlite transaction rollback prevents partial changes on mid-transaction failure', async () => {
    let errorThrown = false;
    const tx = sqlite.transaction(() => {
      db.insert(schema.products)
        .values({
          id: 'rollback-test-id',
          name: 'Rollback Product',
          sku: 'ROLLBACK-SKU',
          unitPriceInCents: 1000,
        })
        .run();
      throw new Error('simulated mid-transaction failure');
    });

    try {
      tx();
    } catch {
      errorThrown = true;
    }

    assert.ok(errorThrown, 'simulated failure should propagate');

    // Verify no partial changes were persisted
    const product = db
      .select()
      .from(schema.products)
      .where(eq(schema.products.id, 'rollback-test-id'))
      .get();
    assert.equal(product, undefined);
  });
});
