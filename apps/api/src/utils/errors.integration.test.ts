import { deleteTestDbAndSidecars } from './integration-test-db-cleanup';
import assert from 'node:assert/strict';
import { describe, it, beforeEach, before, after } from 'node:test';
import fs from 'node:fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { ConflictError, NotFoundError } from './errors';
import * as schema from '../db/schema';

let db: ReturnType<typeof import('../db')>['db'];
let sqlite: ReturnType<typeof import('../db')>['sqlite'];
let productService: typeof import('../modules/products/service');
let returnService: typeof import('../modules/returns/service');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schemaSql = fs.readFileSync(
  path.resolve(__dirname, '../../drizzle/0000_soft_sabra.sql'),
  'utf8'
);

// Remove any leftover test database BEFORE opening a connection to it, so a
// connection is never open while the file is deleted or recreated.
deleteTestDbAndSidecars();

const allTables = [
  'forecasts',
  'inventory',
  'purchase_orders',
  'replenishments',
  'returns',
  'sales',
  'stock_events',
  'suppliers',
  'users',
  'products',
];

before(async () => {
  const [dbModule, productModule, returnModule] = await Promise.all([
    import('../db'),
    import('../modules/products/service'),
    import('../modules/returns/service'),
  ]);

  sqlite = dbModule.sqlite;
  db = dbModule.db;
  productService = productModule;
  returnService = returnModule;

  // Drop all tables idempotently, then create schema in the isolated database.
  sqlite.exec('PRAGMA foreign_keys = OFF');
  for (const table of allTables) {
    sqlite.exec(`DROP TABLE IF EXISTS ${table}`);
  }
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(schemaSql);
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
    const productData = {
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

describe('Return creation transaction safety', () => {
  beforeEach(cleanTables);

  it('creating a return with a missing product fails safely without partial changes', async () => {
    await assert.rejects(
      () =>
        returnService.createReturn({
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
      () => returnService.createReturn({ productId: 'no-inv-product-id', quantity: 1 }),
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

    const created = await returnService.createReturn({
      productId: product.id,
      quantity: 2,
      reason: 'Customer return',
    });

    assert.equal(created.productId, product.id);
    assert.equal(created.quantity, 2);

    const returns = db.select().from(schema.returns).all();
    assert.equal(returns.length, 1);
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
